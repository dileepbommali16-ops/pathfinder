import crypto from "node:crypto";
import {
  callGeminiGenerateContent,
  createGeminiKeyPool,
  handleEdgeOptions as OPTIONS,
  raceGeminiModels,
} from "./_shared.js";

const keyPool = createGeminiKeyPool(45000);

const DISALLOWED_MODEL_RX =
  /(?:-tts|-image|imagen|embed|audio|transcription|robotics|computer-use|vision-preview|banana|argon|omni|experimental|lyria|deep-research|antigravity|veo|live)/i;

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

export { OPTIONS };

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

    const keys = keyPool.getCandidates();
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
      const text = await callGeminiGenerateContent({
        apiKey,
        model,
        contents,
        systemText: sysInstruction,
        generationConfig: buildGenerationConfig(model, {
          temperature,
          maxOutputTokens,
          responseMimeType,
        }),
        safetySettings,
        timeoutMs,
        keyPool,
        tag: "edge-gemini",
      });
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

    const wave1TimeoutMs = hasInlineMedia || isStructuredJson ? 7500 : 5000;
    const wave2TimeoutMs = hasInlineMedia || isStructuredJson ? 8000 : 6500;

    let winner = await raceGeminiModels({
      keyPool,
      models: wave1,
      perAttemptTimeoutMs: wave1TimeoutMs,
      deadlineMs,
      callModelOnce,
    });
    if (!winner) {
      winner = await raceGeminiModels({
        keyPool,
        models: wave2,
        perAttemptTimeoutMs: wave2TimeoutMs,
        deadlineMs,
        callModelOnce,
      });
    }

    if (winner?.text) {
      keyPool.setPreferredKey(winner.apiKey);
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
