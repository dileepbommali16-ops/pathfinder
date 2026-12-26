import { FALLBACK_LIVE_MODEL, PRIMARY_LIVE_MODEL } from "./_models.js";
import {
  createEdgeRateLimiter,
  createGeminiKeyPool,
  handleEdgeOptions as OPTIONS,
  handleGeminiHttpError,
  stripSpeechFormatting,
} from "./_shared.js";

const keyPool = createGeminiKeyPool(45000);
const guardRequest = createEdgeRateLimiter({
  endpoint: "edge-tts",
  windowSec: 60,
  rateLimitDetail: "Too many voice synthesis requests. Please slow down.",
});
const modelKeyCooldownUntil = new Map();
const ttsPcmCache = new Map();
const TTS_CACHE_MAX = 48;

export { OPTIONS };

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


export async function POST(request) {
  try {
    const { error, sess } = await guardRequest(request, {
      requireAuth: true,
      authenticatedLimit: 20,
    });
    if (error) return error;
    if (sess.provider === "credentials") {
      return Response.json(
        { status: "forbidden", detail: "Sign in with Google or GitHub to use voice." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    const body = await request.json().catch(() => ({}));
    const rawText = String(body?.text || "").trim().slice(0, 1500);
    const spokenPrep = rawText
      .replace(/O\(\s*n\s*(?:\*\s*)?log\s*n\s*\)/gi, "Big O of n log n")
      .replace(/O\(\s*log\s*n\s*\)/gi, "Big O of log n")
      .replace(/O\(\s*n\s*(?:²|\^2)\s*\)/gi, "Big O of n squared")
      .replace(/O\(\s*n\s*\*\s*k\s*\)/gi, "Big O of n times k")
      .replace(/O\(\s*m\s*\+\s*n\s*\)/gi, "Big O of m plus n")
      .replace(/O\(\s*n\s*\)/gi, "Big O of n")
      .replace(/O\(\s*1\s*\)/gi, "Big O of 1")
      .replace(/O\(\s*k\s*\)/gi, "Big O of k")
      .replace(/\[([^\[\]]{1,40})\]/g, "$1");
    const normalizedText = stripSpeechFormatting(spokenPrep, true)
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

    const keys = keyPool.getCandidates();
    if (keys.length === 0) {
      console.error("[edge-tts] GEMINI_API_KEY is not configured in Vercel environment.");
      return Response.json({ status: "unavailable", detail: "API key not configured." }, { status: 503 });
    }

    // Strictly GA Gemini 3.8 Puck TTS models with Live WebSocket (gemini-4-live / 3.8-live) fallback
    // so Free Tier 10/day unary quota never leaves spoken replies silent.
    const ttsModels = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
    const liveTtsModels = [PRIMARY_LIVE_MODEL, FALLBACK_LIVE_MODEL];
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
        await handleGeminiHttpError(interResp, {
          apiKey,
          model,
          keyPool,
          tag: "edge-tts",
          onRateLimited: markModelKeyRateLimited,
          allowInteractionFallback: true,
        });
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
        await handleGeminiHttpError(resp, {
          apiKey,
          model,
          keyPool,
          tag: "edge-tts",
          onRateLimited: markModelKeyRateLimited,
        });
      }

      const data = await resp.json();
      const result = mergeB64ToPayload(extractGenerateContentAudioB64(data), model, apiKey);
      if (!result) throw new Error(`${model}:EMPTY`);
      return result;
    };

    const synthesizeViaLiveWs = (apiKey, model, timeoutMs) =>
      new Promise((resolve, reject) => {
        const WsCtor = globalThis.WebSocket;
        if (typeof WsCtor !== "function") {
          reject(new Error(`${model}:WS_UNSUPPORTED`));
          return;
        }
        const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
        const ws = new WsCtor(wsUrl);
        const b64Chunks = [];
        let settled = false;
        let sentTurn = false;

        const finish = (ok, resultOrErr) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            ws.close();
          } catch (err) { console.debug("[edge-tts]", err); }
          if (ok) resolve(resultOrErr);
          else reject(resultOrErr);
        };

        const timer = setTimeout(() => {
          if (b64Chunks.length > 0) {
            const partial = mergeB64ToPayload(b64Chunks, model, apiKey);
            if (partial) {
              finish(true, partial);
              return;
            }
          }
          finish(false, new Error(`${model}:WS_TIMEOUT`));
        }, timeoutMs);

        ws.onopen = () => {
          try {
            ws.send(
              JSON.stringify({
                setup: {
                  model: `models/${model}`,
                  generationConfig: {
                    responseModalities: ["AUDIO"],
                    speechConfig: {
                      voiceConfig: {
                        prebuiltVoiceConfig: { voiceName: "Puck" },
                      },
                    },
                  },
                  systemInstruction: {
                    parts: [
                      {
                        text:
                          "You are a verbatim voice narrator permanently locked to the calm male Puck voice. Read the quoted text aloud ONCE cleanly from start to finish in smooth natural cadence. Never repeat or add extra commentary.",
                      },
                    ],
                  },
                },
              })
            );
          } catch {
            finish(false, new Error(`${model}:WS_SETUP_SEND`));
          }
        };

        ws.onmessage = async (evt) => {
          try {
            let raw;
            if (typeof evt.data === "string") raw = evt.data;
            else if (Buffer.isBuffer(evt.data)) raw = evt.data.toString("utf8");
            else if (evt.data instanceof ArrayBuffer) raw = Buffer.from(evt.data).toString("utf8");
            else if (evt.data && typeof evt.data.text === "function") raw = await evt.data.text();
            else return;

            const msg = JSON.parse(raw);
            if (msg.setupComplete !== undefined && !sentTurn) {
              sentTurn = true;
              ws.send(
                JSON.stringify({
                  clientContent: {
                    turns: [{ role: "user", parts: [{ text: `Say verbatim: "${text}"` }] }],
                    turnComplete: true,
                  },
                })
              );
              return;
            }

            const parts = msg.serverContent?.modelTurn?.parts || [];
            for (const part of parts) {
              if (typeof part?.inlineData?.data === "string" && part.inlineData.data.length > 0) {
                b64Chunks.push(part.inlineData.data);
              }
            }

            if (msg.serverContent?.turnComplete && b64Chunks.length > 0) {
              const merged = mergeB64ToPayload(b64Chunks, model, apiKey);
              if (merged) {
                finish(true, merged);
              } else {
                finish(false, new Error(`${model}:WS_EMPTY`));
              }
            }
          } catch {
            // Wait for valid turn completion frames
          }
        };

        ws.onerror = () => {
          finish(false, new Error(`${model}:WS_ERROR`));
        };

        ws.onclose = (evt) => {
          if (settled) return;
          if (b64Chunks.length > 0) {
            const merged = mergeB64ToPayload(b64Chunks, model, apiKey);
            if (merged) {
              finish(true, merged);
              return;
            }
          }
          if (evt?.code === 1008 || evt?.code === 1011) {
            markModelKeyRateLimited(apiKey, model, evt?.code === 1008 ? 300000 : 45000);
          }
          finish(false, new Error(`${model}:WS_CLOSE_${evt?.code || 0}`));
        };
      });

    let winner = null;

    // Wave 1: Real-time Gemini Live WebSocket Puck synthesis FIRST (gemini-4-live -> gemini-3.8-live)
    // Guarantees Turn 1 ("Hi Boss!...") and any REST fallback use the EXACT same native Live Puck voice.
    if (typeof globalThis.WebSocket === "function") {
      const livePool = keys.slice(0, 3);
      for (const liveModel of liveTtsModels) {
        if (winner) break;
        const liveCandidates = livePool.filter((k) => !isModelKeyCooled(k, liveModel));
        if (liveCandidates.length === 0) continue;
        const wsTimeoutMs = liveModel === liveTtsModels[0] ? 3800 : 5200;
        const racedKeys = liveCandidates.slice(0, 2);
        const wave1LiveTasks = racedKeys.map((k) => synthesizeViaLiveWs(k, liveModel, wsTimeoutMs));
        if (wave1LiveTasks.length > 0) {
          try {
            winner = await Promise.any(wave1LiveTasks);
          } catch {
            // Cool unavailable model on raced keys briefly so subsequent Turn-1 retries fail over in 0ms
            for (const k of racedKeys) {
              markModelKeyRateLimited(k, liveModel, 180000);
            }
          }
        }
      }
    }

    // Wave 2 (Fallback only if all Live WebSocket attempts fail): unary Gemini TTS
    if (!winner) {
      const primaryKeys = keys.filter((k) => !isModelKeyCooled(k, ttsModels[0]));
      const liteKeys = keys.filter((k) => !isModelKeyCooled(k, ttsModels[1]));
      const wave2Tasks = (primaryKeys.length > 0 ? primaryKeys : keys)
        .slice(0, 2)
        .map((k) => synthesizeOnce(k, ttsModels[0], 5500));
      if (wave2Tasks.length > 0) {
        try {
          winner = await Promise.any(wave2Tasks);
        } catch {
          // Proceed to Wave 3 lite fallback
        }
      }

      if (!winner) {
        const wave3Tasks = [];
        for (const k of primaryKeys.slice(2, 4)) {
          wave3Tasks.push(synthesizeOnce(k, ttsModels[0], 5500));
        }
        const litePool = (liteKeys.length > 0 ? liteKeys : keys).slice(0, 2);
        for (const k of litePool) {
          wave3Tasks.push(synthesizeOnce(k, ttsModels[1], 5500));
        }
        if (wave3Tasks.length > 0) {
          try {
            winner = await Promise.any(wave3Tasks);
          } catch {
            // All edge synthesis waves exhausted
          }
        }
      }
    }

    if (winner?.payload) {
      keyPool.setPreferredKey(winner.apiKey);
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
