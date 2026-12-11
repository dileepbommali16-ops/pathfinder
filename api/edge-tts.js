const keyCooldownUntil = new Map();
const modelKeyCooldownUntil = new Map();
const ttsPcmCache = new Map();
const TTS_CACHE_MAX = 48;
let preferredKey = "";

function markModelKeyRateLimited(apiKey, model, cooldownMs = 45000) {
  const k = `${apiKey}:${model}`;
  const until = Date.now() + cooldownMs;
  if (until > (modelKeyCooldownUntil.get(k) || 0)) {
    modelKeyCooldownUntil.set(k, until);
  }
}

function isModelKeyCooled(apiKey, model) {
  const k = `${apiKey}:${model}`;
  const until = modelKeyCooldownUntil.get(k) || 0;
  if (until > Date.now()) return true;
  if (until > 0) modelKeyCooldownUntil.delete(k);
  return false;
}

function setCachedTts(key, value) {
  if (ttsPcmCache.has(key)) ttsPcmCache.delete(key);
  ttsPcmCache.set(key, value);
  if (ttsPcmCache.size > TTS_CACHE_MAX) {
    const oldest = ttsPcmCache.keys().next().value;
    if (oldest !== undefined) ttsPcmCache.delete(oldest);
  }
}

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

function stripWavHeaderToPcm(rawBuf) {
  if (!rawBuf || rawBuf.length === 0) {
    return { pcm: Buffer.alloc(0), sampleRate: 24000 };
  }
  let sampleRate = 24000;
  let pcm = rawBuf;
  if (
    rawBuf.length > 44 &&
    rawBuf.toString("ascii", 0, 4) === "RIFF" &&
    rawBuf.toString("ascii", 8, 12) === "WAVE"
  ) {
    let pos = 12;
    let foundData = null;
    while (pos + 8 <= rawBuf.length) {
      const chunkId = rawBuf.toString("ascii", pos, pos + 4);
      const chunkSize = rawBuf.readUInt32LE(pos + 4);
      const bodyStart = pos + 8;
      const bodyEnd = Math.min(rawBuf.length, bodyStart + chunkSize);
      if (chunkId === "fmt " && bodyEnd - bodyStart >= 16) {
        const parsedRate = rawBuf.readUInt32LE(bodyStart + 4);
        if (parsedRate >= 8000 && parsedRate <= 96000) {
          sampleRate = parsedRate;
        }
      } else if (chunkId === "data") {
        foundData = rawBuf.subarray(bodyStart, bodyEnd);
        break;
      }
      pos = bodyStart + chunkSize + (chunkSize % 2);
    }
    pcm = foundData || rawBuf.subarray(44);
  }
  const evenLen = pcm.length - (pcm.length % 2);
  const cleanPcm = Buffer.from(pcm.subarray(0, evenLen));
  return { pcm: cleanPcm, sampleRate };
}

function applyEdgeFade(pcmBuf, sampleRate = 24000) {
  const totalSamples = Math.floor(pcmBuf.length / 2);
  if (totalSamples <= 0) return pcmBuf;
  // Single smooth 5ms fade-in and 15ms fade-out applied ONCE to the merged PCM buffer
  const fadeInSamples = Math.min(Math.floor(totalSamples / 4), Math.round(sampleRate * 0.005));
  const fadeOutSamples = Math.min(Math.floor(totalSamples / 4), Math.round(sampleRate * 0.015));
  for (let i = 0; i < fadeInSamples; i++) {
    const s = pcmBuf.readInt16LE(i * 2);
    pcmBuf.writeInt16LE(Math.round(s * (i / Math.max(1, fadeInSamples))), i * 2);
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = totalSamples - 1 - i;
    const s = pcmBuf.readInt16LE(idx * 2);
    pcmBuf.writeInt16LE(Math.round(s * (i / Math.max(1, fadeOutSamples))), idx * 2);
  }
  return pcmBuf;
}

function dedupeRepeatedSentences(text) {
  if (!text) return "";
  const sentenceParts = [];
  let partStart = 0;
  let idx = 0;
  while (idx < text.length) {
    if (text[idx] !== "." && text[idx] !== "!" && text[idx] !== "?") {
      idx++;
      continue;
    }
    let partEnd = idx + 1;
    while (text[partEnd] === "." || text[partEnd] === "!" || text[partEnd] === "?") {
      partEnd++;
    }
    sentenceParts.push(text.slice(partStart, partEnd));
    partStart = partEnd;
    idx = partEnd;
  }
  if (partStart < text.length) {
    sentenceParts.push(text.slice(partStart));
  }
  const deduplicated = [];
  for (const part of sentenceParts) {
    const trimmed = part.trim();
    const prev = deduplicated.length ? deduplicated[deduplicated.length - 1].trim() : "";
    if (trimmed.length >= 7 && prev.toLowerCase() === trimmed.toLowerCase()) {
      continue;
    }
    deduplicated.push(part);
  }
  return deduplicated.join("");
}


// --- Request guard: same-origin browser calls only + best-effort per-IP rate limit ---
const RATE_WINDOW_MS = 60000;
const rateBuckets = new Map();

function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    return originUrl.protocol === "https:" && originUrl.host.toLowerCase() === requestUrl.host.toLowerCase();
  } catch {
    return false;
  }
}

function isRateLimited(request, maxPerWindow) {
  const ip = (request.headers.get("x-real-ip") || request.headers.get("x-forwarded-for") || "unknown")
    .split(",")[0]
    .trim();
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (v.reset <= now) rateBuckets.delete(k);
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.reset <= now) {
    rateBuckets.set(ip, { count: 1, reset: now + RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > maxPerWindow;
}

function guardRequest(request, maxPerWindow) {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      { status: "forbidden", detail: "Same-origin request required." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (isRateLimited(request, maxPerWindow)) {
    return Response.json(
      { status: "rate_limited", detail: "Too many requests. Please slow down." },
      { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } }
    );
  }
  return null;
}

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}

export async function POST(request) {
  try {
    const blocked = guardRequest(request, 40);
    if (blocked) return blocked;
    const body = await request.json().catch(() => ({}));
    const rawText = String(body?.text || "").trim().slice(0, 1500);
    const normalizedText = rawText
      .replace(/O\(\s*n\s*(?:\*\s*)?log\s*n\s*\)/gi, "Big O of n log n")
      .replace(/O\(\s*log\s*n\s*\)/gi, "Big O of log n")
      .replace(/O\(\s*n\s*(?:²|\^2)\s*\)/gi, "Big O of n squared")
      .replace(/O\(\s*n\s*\*\s*k\s*\)/gi, "Big O of n times k")
      .replace(/O\(\s*m\s*\+\s*n\s*\)/gi, "Big O of m plus n")
      .replace(/O\(\s*n\s*\)/gi, "Big O of n")
      .replace(/O\(\s*1\s*\)/gi, "Big O of 1")
      .replace(/O\(\s*k\s*\)/gi, "Big O of k")
      .replace(/\[([^\[\]]{1,40})\]/g, "$1")
      .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, " ")
      .replace(/[*_#`>|~]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\b(\w+(?:\s+\w+){0,4})(?:\s+\1\b)+/gi, "$1")
      .trim();
    const cleanedText = dedupeRepeatedSentences(normalizedText).trim();
    const text =
      cleanedText.length > 1100
        ? (() => {
            const cut = cleanedText.lastIndexOf(".", 1100);
            return cut >= 320 ? cleanedText.slice(0, cut + 1).trim() : cleanedText.slice(0, 1100).trim();
          })()
        : cleanedText;
    if (!text) {
      return Response.json({ status: "error", detail: "Text is required." }, { status: 400 });
    }

    const cached = ttsPcmCache.get(text);
    if (cached) {
      return Response.json({
        status: "ok",
        cached: true,
        ...cached,
      });
    }

    const keys = getKeyCandidates();
    if (keys.length === 0) {
      console.error("[edge-tts] GEMINI_API_KEY is not configured in Vercel environment.");
      return Response.json({ status: "unavailable", detail: "API key not configured." }, { status: 503 });
    }

    // Strictly GA Gemini 3.8 Puck TTS models only (never fall back to older preview voices with different timbre).
    // Uses official /v1beta/interactions speech_metadata style for calm, warm, unhurried male Puck delivery,
    // with automatic :generateContent fallback and parallel multi-key racing so 429 keys never add latency.
    const ttsModels = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
    const CALM_PUCK_STYLE =
      "warm, calm, clear, unhurried natural male conversational pace, steady and friendly";

    const extractInteractionAudioB64 = (data) => {
      if (typeof data?.output_audio?.data === "string" && data.output_audio.data.length > 0) {
        return [data.output_audio.data];
      }
      const b64List = [];
      const steps = Array.isArray(data?.steps) ? data.steps : [];
      for (const step of steps) {
        const items = Array.isArray(step?.content) ? step.content : [];
        for (const item of items) {
          if (item?.type === "audio" && typeof item?.data === "string" && item.data.length > 0) {
            b64List.push(item.data);
          }
        }
      }
      if (b64List.length > 0) return b64List;
      const outputs = Array.isArray(data?.outputs) ? data.outputs : [];
      for (const item of outputs) {
        if (item?.type === "audio" && typeof item?.data === "string" && item.data.length > 0) {
          b64List.push(item.data);
        }
      }
      return b64List;
    };

    const extractGenerateContentAudioB64 = (data) => {
      const b64List = [];
      const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
      for (const cand of candidates) {
        const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
        for (const part of parts) {
          const b64 = part?.inlineData?.data;
          if (typeof b64 === "string" && b64.length > 0) {
            b64List.push(b64);
          }
        }
      }
      return b64List;
    };

    const mergeB64ToPayload = (b64List, model, apiKey) => {
      const pcmParts = [];
      let sampleRate = 24000;
      for (const b64 of b64List) {
        const rawBuf = Buffer.from(b64, "base64");
        const { pcm, sampleRate: detectedRate } = stripWavHeaderToPcm(rawBuf);
        if (pcm.length > 0) {
          sampleRate = detectedRate;
          pcmParts.push(pcm);
        }
      }
      if (pcmParts.length === 0) return null;
      const merged = applyEdgeFade(Buffer.concat(pcmParts), sampleRate);
      return {
        apiKey,
        payload: {
          pcm_base64: merged.toString("base64"),
          sample_rate: sampleRate,
          voice: "Puck",
          provider: "gemini-3.8-edge-puck",
          model,
        },
      };
    };

    const synthesizeOnce = async (apiKey, model, timeoutMs) => {
      // 1. Official /v1beta/interactions API with calm speech_metadata style control
      const interResp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model,
          input: [
            {
              type: "user_input",
              content: [
                {
                  type: "text",
                  text,
                  annotations: [
                    {
                      type: "speech_metadata",
                      style: CALM_PUCK_STYLE,
                    },
                  ],
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [{ voice: "Puck" }],
          },
        }),
      });

      if (interResp.ok) {
        const data = await interResp.json();
        const result = mergeB64ToPayload(extractInteractionAudioB64(data), model, apiKey);
        if (result) return result;
      } else {
        const errTxt = await interResp.text().catch(() => "");
        if (interResp.status === 429) {
          markModelKeyRateLimited(apiKey, model, 45000);
          console.warn(`[edge-tts] ${model} HTTP 429 quota failover; rotating key/model.`);
          throw new Error(`${model}:HTTP_429`);
        }
        if (
          interResp.status === 401 ||
          interResp.status === 403 ||
          (interResp.status === 400 && /api key not valid/i.test(errTxt))
        ) {
          markKeyRateLimited(apiKey, 3600000);
          throw new Error(`${model}:AUTH_${interResp.status}`);
        }
        // Only fall through to :generateContent if /interactions returned schema/endpoint mismatch (400/404)
        if (interResp.status !== 400 && interResp.status !== 404) {
          console.warn(`[edge-tts] ${model} interactions HTTP ${interResp.status}: ${errTxt.slice(0, 140)}`);
          throw new Error(`${model}:HTTP_${interResp.status}`);
        }
      }

      // 2. Clean :generateContent fallback (strictly locked to voiceName: "Puck")
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: "Puck",
                },
              },
            },
          },
        }),
      });
      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => "");
        if (resp.status === 429) {
          markModelKeyRateLimited(apiKey, model, 45000);
          console.warn(`[edge-tts] ${model} HTTP 429 quota failover; trying next TTS model.`);
        } else if (
          resp.status === 401 ||
          resp.status === 403 ||
          (resp.status === 400 && /api key not valid/i.test(errTxt))
        ) {
          markKeyRateLimited(apiKey, 3600000);
        } else {
          console.warn(`[edge-tts] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 160)}`);
        }
        throw new Error(`${model}:HTTP_${resp.status}`);
      }

      const data = await resp.json();
      const result = mergeB64ToPayload(extractGenerateContentAudioB64(data), model, apiKey);
      if (!result) throw new Error(`${model}:EMPTY`);
      return result;
    };

    // Wave 1: Race up to 2 healthy keys on primary gemini-3.8-flash-tts simultaneously (~1.2-2.5s)
    const primaryKeys = keys.filter((k) => !isModelKeyCooled(k, ttsModels[0]));
    const liteKeys = keys.filter((k) => !isModelKeyCooled(k, ttsModels[1]));
    const wave1Tasks = (primaryKeys.length > 0 ? primaryKeys : keys)
      .slice(0, 2)
      .map((k) => synthesizeOnce(k, ttsModels[0], 6000));

    let winner = null;
    if (wave1Tasks.length > 0) {
      try {
        winner = await Promise.any(wave1Tasks);
      } catch {
        // Proceed to Wave 2 with remaining healthy keys + gemini-3.8-flash-lite-tts
      }
    }

    if (!winner) {
      const wave2Tasks = [];
      const extraPrimary = primaryKeys.slice(2, 4);
      for (const k of extraPrimary) {
        wave2Tasks.push(synthesizeOnce(k, ttsModels[0], 6000));
      }
      const litePool = (liteKeys.length > 0 ? liteKeys : keys).slice(0, 2);
      for (const k of litePool) {
        wave2Tasks.push(synthesizeOnce(k, ttsModels[1], 6000));
      }
      if (wave2Tasks.length > 0) {
        try {
          winner = await Promise.any(wave2Tasks);
        } catch {
          // All TTS waves exhausted
        }
      }
    }

    if (winner?.payload) {
      preferredKey = winner.apiKey;
      setCachedTts(text, winner.payload);
      return Response.json({
        status: "ok",
        ...winner.payload,
      });
    }

    return Response.json({ status: "fallback_live", text, voice: "Puck", provider: "gemini-3.8-edge-puck" });
  } catch (err) {
    console.error("[edge-tts] Unhandled error:", err?.message || err);
    return Response.json({ status: "error", detail: "Internal edge TTS error." }, { status: 500 });
  }
}
