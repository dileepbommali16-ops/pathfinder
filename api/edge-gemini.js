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
    process.env.GEMINI_API_KEY_4,
    process.env.GEMINI_API_KEY_5,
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
  const clampedTokens = Math.min(6144, Math.max(64, Number(maxOutputTokens) || 1400));
  const mime =
    typeof responseMimeType === "string" && responseMimeType.trim() && !/^gemma-/i.test(model)
      ? responseMimeType.trim()
      : "";

  // Gemini 3.5 Flash-Lite, 3.6 Flash, and 3.1 Flash-Lite support thinkingLevel: "minimal"
  // (3.6 Flash defaults to "medium" thinking if omitted, adding 6-10s latency and starving JSON output).
  if (/^gemini-3\.(?:5-flash-lite|6-flash|1-flash-lite)$/i.test(model)) {
    const cfg = {
      maxOutputTokens: clampedTokens,
      thinkingConfig: { thinkingLevel: "minimal" },
    };
    if (mime) cfg.responseMimeType = mime;
    return cfg;
  }

  // Gemini 3.8 Flash and Gemini 4 models reject "minimal"; lowest valid level is "low".
  // Reserve headroom so reasoning tokens never truncate large structured JSON payloads (e.g. ResumeFeedback).
  if (/^gemini-(?:3\.8-flash|4-)/i.test(model)) {
    const cfg = {
      maxOutputTokens: Math.min(6144, Math.max(clampedTokens, 3600)),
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

    const isStructuredJson = Boolean(responseMimeType && /json/i.test(responseMimeType));
    const hasInlineMedia = contents.some(
      (turn) => Array.isArray(turn?.parts) && turn.parts.some((p) => p && (p.inlineData || p.inline_data))
    );

    const extractValidJsonText = (rawText) => {
      let stripped = rawText.replace(/^```(?:json)?\s*/i, "").trim();
      if (stripped.endsWith("```")) {
        stripped = stripped.slice(0, -3).trim();
      }
      try {
        const parsed = JSON.parse(stripped);
        if (parsed && typeof parsed === "object") return stripped;
      } catch {
        const start = stripped.indexOf("{");
        const end = stripped.lastIndexOf("}");
        if (start !== -1 && end > start) {
          const slice = stripped.slice(start, end + 1);
          try {
            const parsed = JSON.parse(slice);
            if (parsed && typeof parsed === "object") return slice;
          } catch {
            // Fall through to null
          }
        }
      }
      return null;
    };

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
        let retryableKey = false;
        if (resp.status === 429) {
          retryableKey = true;
          markKeyRateLimited(apiKey, 45000);
          console.warn(`[edge-gemini] ${model} HTTP 429; rotating key.`);
        } else if (
          resp.status === 401 ||
          resp.status === 403 ||
          (resp.status === 400 && /api key not valid/i.test(errTxt))
        ) {
          retryableKey = true;
          markKeyRateLimited(apiKey, 3600000);
        } else {
          console.warn(`[edge-gemini] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 140)}`);
        }
        const err = new Error(`${model}:HTTP_${resp.status}`);
        err.retryableKey = retryableKey;
        throw err;
      }

      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((p) => typeof p?.text === "string" && !p?.thought)
        .map((p) => p.text)
        .join("")
        .trim();
      if (!text) throw new Error(`${model}:EMPTY`);
      if (isStructuredJson) {
        const validJson = extractValidJsonText(text);
        if (!validJson) {
          console.warn(`[edge-gemini] ${model} returned truncated/invalid JSON; letting other raced models win.`);
          throw new Error(`${model}:INVALID_JSON`);
        }
        return { text: validJson, model, apiKey };
      }
      return { text, model, apiKey };
    };

    // Wave 1: Race all three minimal-thinking models across distinct healthy keys so a single 429/503 never stalls Wave 1.
    const wave1 = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"];
    const wave2 = ["gemini-3.8-flash", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-flash-latest"];
    if (
      requestedModel &&
      !wave1.includes(requestedModel) &&
      !wave2.includes(requestedModel) &&
      !/^gemma-/i.test(requestedModel)
    ) {
      wave2.unshift(requestedModel);
    }
    if (!hasInlineMedia) {
      wave2.push("gemma-4-31b-it");
    }

    // Keep total relay wall-clock under Render's 18s client socket timeout so Wave 2 can always complete.
    const deadlineMs = Date.now() + (hasInlineMedia || isStructuredJson ? 15500 : 12000);

    const raceModels = async (models, perAttemptTimeoutMs) => {
      const keyPool = getKeyCandidates();
      if (keyPool.length === 0) return null;
      // Only retry across additional key rounds if the wave failed due to key quota/auth (429/401/403),
      // never waste 4x timeout looping on upstream 503 overload or AbortError timeouts.
      const maxRounds = Math.min(2, keyPool.length);
      for (let round = 0; round < maxRounds; round++) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs < 1500) return null;
        const roundKeys = getKeyCandidates();
        if (roundKeys.length === 0) return null;
        const attemptTimeout = Math.min(perAttemptTimeoutMs, remainingMs);
        try {
          return await Promise.any(
            models.map((m, idx) => {
              // getKeyCandidates() already re-sorts healthy keys to the front and cooled keys to the back.
              const assignedKey = roundKeys[idx % roundKeys.length];
              return callModelOnce(assignedKey, m, attemptTimeout);
            })
          );
        } catch (aggErr) {
          const errs = Array.isArray(aggErr?.errors) ? aggErr.errors : [];
          const hasRetryableKeyErr = errs.some((e) => Boolean(e?.retryableKey));
          if (!hasRetryableKeyErr) {
            return null;
          }
        }
      }
      return null;
    };

    const wave1TimeoutMs = hasInlineMedia || isStructuredJson ? 7500 : 5000;
    const wave2TimeoutMs = hasInlineMedia || isStructuredJson ? 8000 : 6500;

    let winner = await raceModels(wave1, wave1TimeoutMs);
    if (!winner) {
      winner = await raceModels(wave2, wave2TimeoutMs);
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
