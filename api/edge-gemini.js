import crypto from "node:crypto";

const keyCooldownUntil = new Map();
let preferredKey = "";

const DISALLOWED_MODEL_RX =
  /(?:-tts|-image|imagen|embed|audio|transcription|robotics|computer-use|vision-preview|banana|argon|omni|experimental|lyria|deep-research|antigravity|veo|live)/i;

function markKeyRateLimited(apiKey, cooldownMs = 45000) {
  if (!apiKey) return;
  const until = Date.now() + cooldownMs;
  if (until > (keyCooldownUntil.get(apiKey) || 0)) {
    keyCooldownUntil.set(apiKey, until);
  }
  if (preferredKey === apiKey) preferredKey = "";
}

function getKeyCandidates() {
  const seen = new Set();
  for (const rawEnv of [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEY_FALLBACK,
    process.env.GEMINI_API_KEYS,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
  ]) {
    if (!rawEnv) continue;
    for (const part of String(rawEnv).split(/[,;\r\n]+/)) {
      const cleaned = part.trim();
      if (cleaned) seen.add(cleaned);
    }
  }
  const now = Date.now();
  const healthy = [];
  const cooled = [];
  if (preferredKey && seen.has(preferredKey) && (keyCooldownUntil.get(preferredKey) || 0) <= now) {
    healthy.push(preferredKey);
  }
  for (const k of seen) {
    if (k === preferredKey && healthy.includes(k)) continue;
    const until = keyCooldownUntil.get(k) || 0;
    if (until <= now) {
      keyCooldownUntil.delete(k);
      healthy.push(k);
    } else {
      cooled.push({ k, until });
    }
  }
  cooled.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooled.map((x) => x.k)];
}

export function verifyRelaySignature(rawBody, tsHeader, sigHeader, secret = process.env.JWT_SECRET) {
  const cleanSecret = String(secret || "").trim();
  if (!cleanSecret || !tsHeader || !sigHeader) return false;
  const ts = Number.parseInt(String(tsHeader).trim(), 10);
  if (!Number.isFinite(ts)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > 120) return false;

  try {
    const expected = crypto
      .createHmac("sha256", cleanSecret)
      .update(`edge-gemini.${ts}.${rawBody}`)
      .digest();
    const provided = Buffer.from(String(sigHeader).trim(), "base64url");
    if (expected.length !== provided.length) return false;
    return crypto.timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

function buildGenerationConfig(model, { temperature, maxOutputTokens, responseMimeType }) {
  const clampedTokens = Math.min(4096, Math.max(64, Number(maxOutputTokens) || 1400));
  const mime =
    typeof responseMimeType === "string" && responseMimeType.trim() && !/^gemma-/i.test(model)
      ? responseMimeType.trim()
      : "";

  if (/^gemini-3\.5-flash-lite$/i.test(model)) {
    const cfg = {
      maxOutputTokens: clampedTokens,
      thinkingConfig: { thinkingLevel: "minimal" },
    };
    if (mime) cfg.responseMimeType = mime;
    return cfg;
  }

  if (/^gemini-4-/i.test(model)) {
    const cfg = {
      maxOutputTokens: Math.max(clampedTokens, 2048),
      thinkingConfig: { thinkingLevel: "low" },
    };
    if (mime) cfg.responseMimeType = mime;
    return cfg;
  }

  const cfg = {
    temperature: Number.isFinite(Number(temperature)) ? Math.min(2, Math.max(0, Number(temperature))) : 0.25,
    maxOutputTokens: clampedTokens,
  };
  if (mime) cfg.responseMimeType = mime;
  return cfg;
}

function sanitizeRequestedModel(rawModel) {
  const m = String(rawModel || "").trim().replace(/^models\//i, "");
  if (!m || m.length > 64) return "";
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(m)) return "";
  if (DISALLOWED_MODEL_RX.test(m)) return "";
  return m;
}

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}

/**
 * Authenticated server-to-server Gemini REST relay for the Render backend.
 * Protected by HMAC-SHA256 using the shared JWT_SECRET so external callers cannot invoke it.
 * Uses Vercel's non-geo-blocked egress and the multi-account Gemini API key pool.
 */
export async function POST(req) {
  try {
    const rawBody = await req.text();
    const tsHeader = req.headers.get("x-pf-relay-ts") || "";
    const sigHeader = req.headers.get("x-pf-relay-sig") || "";

    if (!verifyRelaySignature(rawBody, tsHeader, sigHeader)) {
      return Response.json(
        { status: "unauthorized", detail: "Invalid or expired relay signature." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return Response.json(
        { status: "invalid", detail: "Malformed JSON payload." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const contents = Array.isArray(body?.contents) ? body.contents.slice(0, 24) : [];
    if (contents.length === 0) {
      return Response.json(
        { status: "invalid", detail: "contents array is required." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const sysInstruction = typeof body?.sys_instruction === "string" ? body.sys_instruction.trim() : "";
    const temperature = body?.temperature;
    const maxOutputTokens = body?.max_output_tokens;
    const responseMimeType = typeof body?.response_mime_type === "string" ? body.response_mime_type.trim() : "";
    const requestedModel = sanitizeRequestedModel(body?.model);

    const keys = getKeyCandidates();
    if (keys.length === 0) {
      return Response.json(
        { status: "unavailable", detail: "GEMINI_API_KEY not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    const safetySettings = [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
    ];

    const callModelOnce = async (apiKey, model, timeoutMs) => {
      const isGemma = /^gemma-/i.test(model);
      const effectiveContents =
        isGemma && sysInstruction
          ? [
              {
                role: "user",
                parts: [{ text: `${sysInstruction}\n\n` }, ...(Array.isArray(contents[0]?.parts) ? contents[0].parts : [])],
              },
              ...contents.slice(1),
            ]
          : contents;

      const payload = {
        contents: effectiveContents,
        generationConfig: buildGenerationConfig(model, {
          temperature,
          maxOutputTokens,
          responseMimeType,
        }),
        safetySettings,
      };
      if (sysInstruction && !isGemma) {
        payload.systemInstruction = { parts: [{ text: sysInstruction }] };
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify(payload),
      });

      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => "");
        if (resp.status === 429) {
          markKeyRateLimited(apiKey, 45000);
          console.warn(`[edge-gemini] ${model} HTTP 429; rotating key.`);
        } else if (
          resp.status === 401 ||
          resp.status === 403 ||
          (resp.status === 400 && /api key not valid/i.test(errTxt))
        ) {
          markKeyRateLimited(apiKey, 3600000);
        } else {
          console.warn(`[edge-gemini] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 140)}`);
        }
        throw new Error(`${model}:HTTP_${resp.status}`);
      }

      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((p) => typeof p?.text === "string" && !p?.thought)
        .map((p) => p.text)
        .join("")
        .trim();
      if (!text) throw new Error(`${model}:EMPTY`);
      return { text, model, apiKey };
    };

    const wave1 = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
    if (requestedModel && !wave1.includes(requestedModel) && !/^gemma-/i.test(requestedModel)) {
      wave1.unshift(requestedModel);
    }
    const wave2 = ["gemini-4-hydrogen", "gemini-flash-latest"];
    const hasInlineMedia = contents.some(
      (turn) => Array.isArray(turn?.parts) && turn.parts.some((p) => p && (p.inlineData || p.inline_data))
    );
    if (!hasInlineMedia) {
      wave2.push("gemma-4-31b-it");
    }

    const raceModels = async (models, timeoutMs) => {
      const keyPool = getKeyCandidates();
      for (const apiKey of keyPool.slice(0, 4)) {
        try {
          return await Promise.any(models.map((m) => callModelOnce(apiKey, m, timeoutMs)));
        } catch {
          // Rotate to next healthy key in pool
        }
      }
      return null;
    };

    let winner = await raceModels(wave1.slice(0, 2), hasInlineMedia ? 8500 : 5500);
    if (!winner) {
      winner = await raceModels(wave2, hasInlineMedia ? 9500 : 7000);
    }

    if (winner?.text) {
      preferredKey = winner.apiKey;
      return Response.json(
        {
          status: "ok",
          text: winner.text,
          model: winner.model,
          provider: "vercel-edge-gemini-relay",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(
      { status: "unavailable", detail: "All Gemini relay models temporarily busy." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[edge-gemini] Unhandled error:", err?.message || err);
    return Response.json(
      { status: "error", detail: "Internal relay error." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
