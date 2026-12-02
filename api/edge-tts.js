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

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawText = String(body?.text || "").trim().slice(0, 1500);
    const cleanedText = rawText
      .replace(/O\(\s*n\s*(?:\*|\s+)?log\s*n\s*\)/gi, "Big O of n log n")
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
      .replace(/([^.!?]{6,}[.!?])\s*\1+/gi, "$1")
      .trim();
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

    // Prioritize gemini-3.8-flash-lite-tts first (fastest, high-volume GA TTS model for voice agents)
    const ttsModels = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview"];

    for (const apiKey of keys) {
      let model429s = 0;
      for (const model of ttsModels) {
        if (isModelKeyCooled(apiKey, model)) {
          model429s += 1;
          continue;
        }
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const resp = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            signal: AbortSignal.timeout(9500),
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
              model429s += 1;
              markModelKeyRateLimited(apiKey, model, 45000);
              console.warn(`[edge-tts] ${model} HTTP 429 quota failover; trying next TTS model.`);
              continue;
            }
            console.warn(`[edge-tts] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 160)}`);
            if (resp.status === 401 || resp.status === 403 || (resp.status === 400 && /api key not valid/i.test(errTxt))) {
              markKeyRateLimited(apiKey, 3600000);
              break;
            }
            continue;
          }

          const data = await resp.json();
          const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
          const pcmParts = [];
          let sampleRate = 24000;

          for (const cand of candidates) {
            const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
            for (const part of parts) {
              const b64 = part?.inlineData?.data;
              if (typeof b64 === "string" && b64.length > 0) {
                const rawBuf = Buffer.from(b64, "base64");
                const { pcm, sampleRate: detectedRate } = stripWavHeaderToPcm(rawBuf);
                if (pcm.length > 0) {
                  sampleRate = detectedRate;
                  pcmParts.push(pcm);
                }
              }
            }
          }

          if (pcmParts.length > 0) {
            preferredKey = apiKey;
            const merged = applyEdgeFade(Buffer.concat(pcmParts), sampleRate);
            const payload = {
              pcm_base64: merged.toString("base64"),
              sample_rate: sampleRate,
              voice: "Puck",
              provider: "gemini-3.8-edge-puck",
              model,
            };
            setCachedTts(text, payload);
            return Response.json({
              status: "ok",
              ...payload,
            });
          }
        } catch (err) {
          if (err?.name === "TimeoutError" || err?.name === "AbortError") {
            console.warn(`[edge-tts] ${model} timed out; trying fallback.`);
            continue;
          }
          console.warn(`[edge-tts] ${model} retry notice:`, err?.name || "request_failed");
        }
      }
      if (model429s >= ttsModels.length) {
        markKeyRateLimited(apiKey, 45000);
      }
    }

    return Response.json({ status: "fallback_live", text, voice: "Puck", provider: "gemini-3.8-edge-puck" });
  } catch (err) {
    console.error("[edge-tts] Unhandled error:", err?.message || err);
    return Response.json({ status: "error", detail: "Internal edge TTS error." }, { status: 500 });
  }
}
