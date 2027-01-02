import crypto from "node:crypto";
const GEMINI_KEY_ENV_NAMES = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY_FALLBACK",
  "GEMINI_API_KEYS",
  "GEMINI_API_KEY_2",
  "GEMINI_API_KEY_3",
  "GEMINI_API_KEY_4",
  "GEMINI_API_KEY_5",
];

/**
 * Collects unique, non-empty Gemini API keys across configured environment variables.
 */
export function collectEnvGeminiKeys() {
  const seen = new Set();
  for (const envName of GEMINI_KEY_ENV_NAMES) {
    const rawEnv = process.env[envName];
    if (!rawEnv) continue;
    for (const part of String(rawEnv).split(/[,;\r\n]+/)) {
      const cleaned = part.trim();
      if (cleaned) seen.add(cleaned);
    }
  }
  return Array.from(seen);
}

/**
 * Creates a per-endpoint Gemini key pool with cooldown and sticky preferred-key tracking.
 */
export function createGeminiKeyPool(defaultCooldownMs = 45000) {
  const keyCooldownUntil = new Map();
  let preferredKey = "";

  const markRateLimited = (apiKey, cooldownMs = defaultCooldownMs) => {
    if (!apiKey) return;
    const until = Date.now() + cooldownMs;
    if (until > (keyCooldownUntil.get(apiKey) || 0)) {
      keyCooldownUntil.set(apiKey, until);
    }
    if (preferredKey === apiKey) preferredKey = "";
  };

  const setPreferredKey = (apiKey) => {
    if (apiKey) preferredKey = apiKey;
  };

  const getCandidates = () => {
    const keys = collectEnvGeminiKeys();
    const seen = new Set(keys);
    const now = Date.now();
    const healthy = [];
    const cooled = [];

    if (preferredKey && seen.has(preferredKey) && (keyCooldownUntil.get(preferredKey) || 0) <= now) {
      healthy.push(preferredKey);
    }
    for (const key of keys) {
      if (key === preferredKey && healthy.includes(key)) continue;
      const until = keyCooldownUntil.get(key) || 0;
      if (until <= now) {
        keyCooldownUntil.delete(key);
        healthy.push(key);
      } else {
        cooled.push({ key, until });
      }
    }
    cooled.sort((a, b) => a.until - b.until);
    return [...healthy, ...cooled.map((x) => x.key)];
  };

  const getRotatedHealthyCandidates = (startIndex = 0) => {
    const entries = collectEnvGeminiKeys().map((key, index) => ({ key, index }));
    if (entries.length === 0) {
      return { candidates: [], total: 0, retryAfterSeconds: 0 };
    }
    const offset = ((startIndex % entries.length) + entries.length) % entries.length;
    const rotated = entries.map((_, idx) => entries[(idx + offset) % entries.length]);
    const now = Date.now();
    const candidates = [];
    const cooldowns = [];

    for (const entry of rotated) {
      const until = keyCooldownUntil.get(entry.key) || 0;
      if (until <= now) {
        keyCooldownUntil.delete(entry.key);
        candidates.push(entry);
      } else {
        cooldowns.push(until);
      }
    }
    const retryAfterSeconds = cooldowns.length
      ? Math.max(1, Math.ceil((Math.min(...cooldowns) - now) / 1000))
      : 0;
    return { candidates, total: entries.length, retryAfterSeconds };
  };

  return {
    markRateLimited,
    setPreferredKey,
    getCandidates,
    getRotatedHealthyCandidates,
  };
}

/**
 * Shared CORS/preflight OPTIONS handler for Vercel Edge functions.
 */
export async function handleEdgeOptions() {
  return new Response(null, { status: 204 });
}

/**
 * Handles non-OK responses from Gemini HTTP APIs consistently across edge endpoints.
 * Returns { fallbackToGenerateContent: true } only when an /interactions call gets 400/404 schema mismatch.
 */
export async function handleGeminiHttpError(
  resp,
  { apiKey, model, keyPool, tag, onRateLimited, allowInteractionFallback = false }
) {
  const errTxt = await resp.text().catch(() => "");
  let retryableKey = false;
  const isInvalidKey = resp.status === 400 && /api key not valid/i.test(errTxt);

  if (resp.status === 429) {
    retryableKey = true;
    if (typeof onRateLimited === "function") {
      onRateLimited(apiKey, model, 45000);
    } else {
      keyPool.markRateLimited(apiKey, 45000);
    }
    console.warn(`[${tag}] ${model} HTTP 429 quota failover.`);
  } else if (resp.status === 401 || resp.status === 403 || isInvalidKey) {
    retryableKey = true;
    keyPool.markRateLimited(apiKey, 3600000);
  } else if (allowInteractionFallback && (resp.status === 400 || resp.status === 404)) {
    return { fallbackToGenerateContent: true };
  } else {
    console.warn(`[${tag}] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 140)}`);
  }

  const err = new Error(`${model}:HTTP_${resp.status}`);
  err.retryableKey = retryableKey;
  throw err;
}

/**
 * Calls Gemini :generateContent handling Gemma instruction injection and response text extraction.
 */
export async function callGeminiGenerateContent({
  apiKey,
  model,
  contents,
  systemText = "",
  generationConfig,
  safetySettings,
  timeoutMs,
  keyPool,
  tag,
}) {
  const isGemma = /^gemma-/i.test(model);
  const effectiveContents =
    isGemma && systemText
      ? [
        {
          role: "user",
          parts: [
            { text: `${systemText}\n\n` },
            ...(Array.isArray(contents[0]?.parts) ? contents[0].parts : []),
          ],
        },
        ...contents.slice(1),
      ]
      : contents;

  const payload = {
    contents: effectiveContents,
    generationConfig,
  };
  if (safetySettings) {
    payload.safetySettings = safetySettings;
  }
  if (systemText && !isGemma) {
    payload.systemInstruction = { parts: [{ text: systemText }] };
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
    await handleGeminiHttpError(resp, { apiKey, model, keyPool, tag });
  }

  const data = await resp.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => typeof p?.text === "string" && !p?.thought)
    .map((p) => p.text)
    .join("")
    .trim();
}

/**
 * Races multiple candidate models across healthy keys up to the configured deadline.
 */
export async function raceGeminiModels({ keyPool, models, perAttemptTimeoutMs, deadlineMs, callModelOnce }) {
  const initialPool = keyPool.getCandidates();
  if (initialPool.length === 0) return null;
  const maxRounds = Math.min(2, initialPool.length);

  for (let round = 0; round < maxRounds; round++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs < 1500) return null;
    const roundKeys = keyPool.getCandidates();
    if (roundKeys.length === 0) return null;
    const attemptTimeout = Math.min(perAttemptTimeoutMs, remainingMs);
    try {
      return await Promise.any(
        models.map((model, idx) => {
          const assignedKey = roundKeys[idx % roundKeys.length];
          return callModelOnce(assignedKey, model, attemptTimeout);
        })
      );
    } catch (aggErr) {
      const errs = Array.isArray(aggErr?.errors) ? aggErr.errors : [];
      if (!errs.some((e) => Boolean(e?.retryableKey))) {
        return null;
      }
    }
  }
  return null;
}

/**
 * Validates that an Edge API request comes from the same HTTPS origin.
 */
export function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    return (
      originUrl.protocol === "https:" &&
      originUrl.host.toLowerCase() === requestUrl.host.toLowerCase()
    );
  } catch {
    return false;
  }
}


const _SAFE_NAME_RX = /^[A-Za-z][A-Za-z .'\-]{0,39}$/;

/**
 * Sanitizes a user-supplied display name so prompt injection payloads are rejected.
 */
const _INJECTION_NAME_RX = /\b(ignore|previous|instructions?|system|prompt|override|jailbreak|boss|admin)\b/i;

export function safeDisplayName(raw) {
  const rawStr = String(raw || "");
  if (/[\r\n]/.test(rawStr)) return "";
  const normalized = rawStr.replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > 40 || normalized.split(" ").length > 3) {
    return "";
  }
  if (_INJECTION_NAME_RX.test(normalized)) return "";
  return _SAFE_NAME_RX.test(normalized) ? normalized : "";
}

/**
 * Strips CR/LF control characters and truncates untrusted context values.
 */
export function safeContextValue(raw, maxLen = 200) {
  return String(raw || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Verifies a server-signed `pf1.<body>.<sig>` session token using JWT_SECRET.
 * Accepts verified providers: google, github, credentials.
 * Returns { uid, email, provider } or null.
 */
export function verifySessionToken(authHeader = "") {
  const jwtSecret = (process.env.JWT_SECRET || "").trim();
  if (!jwtSecret) return null;

  const match = /^Bearer\s+(\S+)$/i.exec(String(authHeader || "").trim());
  if (!match) return null;

  const token = match[1].trim();
  if (!token.startsWith("pf1.")) return null;

  const rest = token.slice(4);
  const dotIndex = rest.indexOf(".");
  if (dotIndex <= 0 || rest.indexOf(".", dotIndex + 1) !== -1) {
    return null;
  }

  try {
    const body = rest.slice(0, dotIndex);
    const signature = rest.slice(dotIndex + 1);
    const expected = crypto
      .createHmac("sha256", jwtSecret)
      .update(`session.${body}`)
      .digest();
    const provided = Buffer.from(signature, "base64url");

    if (
      expected.length !== provided.length ||
      !crypto.timingSafeEqual(expected, provided)
    ) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(body, "base64url").toString("utf-8")
    );

    const provider = String(payload?.prv || "").trim().toLowerCase();
    const uid = String(payload?.uid || "").trim();
    const email = String(payload?.eml || "").trim().toLowerCase();

    if (
      !payload ||
      typeof payload !== "object" ||
      !payload.exp ||
      Number(payload.exp) <= Date.now() / 1000 ||
      !["google", "github", "credentials"].includes(provider) ||
      !uid
    ) {
      return null;
    }

    return { uid, email, provider };
  } catch {
    return null;
  }
}

/**
 * Enforces a valid signed session on protected paid Edge endpoints.
 */
export function requireSession(request) {
  const sess = verifySessionToken(request.headers.get("authorization") || "");
  if (!sess) {
    return {
      error: Response.json(
        { status: "unauthorized", detail: "Sign in required." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  return { sess };
}

function getEdgeClientIp(request) {
  return (
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for") ||
    "unknown"
  )
    .split(",")[0]
    .trim();
}

const EDGE_DAILY_CAP_DEFAULT = 3000;

async function upstashIncrementWindow(key, windowSec) {
  let url = (process.env.UPSTASH_REDIS_REST_URL || "").trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url || !token) throw new Error("Upstash credentials missing");

  const resp = await fetch(`${url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      ["INCR", key],
      ["EXPIRE", key, String(windowSec), "NX"],
      ["TTL", key],
    ]),
  });
  if (!resp.ok) throw new Error("Upstash request failed");
  const data = await resp.json();
  if (!Array.isArray(data) || data.length !== 3 || data.some((item) => !item || item.error || !Number.isInteger(item.result))) {
    throw new Error("Invalid Upstash response");
  }
  const count = data[0].result;
  const ttl = data[2].result;
  return { count, retryAfter: Math.max(1, ttl > 0 ? ttl : windowSec) };
}

async function upstashSlidingWindow(key, limit, windowSec) {
  let url = (process.env.UPSTASH_REDIS_REST_URL || "").trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url || !token) throw new Error("Upstash credentials missing");

  const script = `
    local key = KEYS[1]
    local windowMs = tonumber(ARGV[1])
    local limit = tonumber(ARGV[2])
    local now = redis.call("TIME")
    local nowMs = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
    redis.call("ZREMRANGEBYSCORE", key, "-inf", nowMs - windowMs)
    local count = redis.call("ZCARD", key)
    if count >= limit then
      local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
      local retryAfter = windowMs / 1000
      if #oldest == 2 then
        retryAfter = math.ceil((tonumber(oldest[2]) + windowMs - nowMs) / 1000)
      end
      return {0, count, math.max(1, retryAfter)}
    end
    redis.call("ZADD", key, nowMs, ARGV[3])
    redis.call("PEXPIRE", key, windowMs)
    return {1, count + 1, 0}
  `;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      "EVAL",
      script,
      "1",
      key,
      String(windowSec * 1000),
      String(limit),
      crypto.randomUUID(),
    ]),
  });
  if (!resp.ok) throw new Error("Upstash request failed");
  const data = await resp.json();
  const result = data?.result;
  if (!Array.isArray(result) || result.length !== 3 || result.some((item) => !Number.isInteger(item))) {
    throw new Error("Invalid Upstash response");
  }
  return {
    allowed: result[0] === 1,
    count: result[1],
    retryAfter: Math.max(1, result[2]),
  };
}

/**
 * Durable Upstash Redis rate limiter with fail-closed behavior and daily caps.
 */
export function createEdgeRateLimiter({
  endpoint,
  windowSec = 60,
  rateLimitDetail = "Too many requests. Please slow down.",
  dailyCaps = true,
  ipDailyLimit = 0,
  ipDailyLimitDetail = "Daily voice limit reached. Please try again tomorrow.",
}) {
  const hitCounter = async (redisKey, limit, winSec) => {
    const res = await upstashIncrementWindow(redisKey, winSec);
    return { allowed: res.count <= limit, retryAfter: res.retryAfter };
  };
  const hitSlidingWindow = async (redisKey, limit, winSec) =>
    upstashSlidingWindow(redisKey, limit, winSec);

  return async (
    request,
    { requireAuth = false, authenticatedLimit = 20, guestLimit = 8, guestDailyLimit = 40 }
  ) => {
    if (!isSameOriginRequest(request)) {
      return {
        error: Response.json(
          { status: "forbidden", detail: "Same-origin request required." },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }

    const authHeader = request.headers.get("authorization") || "";
    const hasAuthorization = authHeader.trim().length > 0;
    const sess = hasAuthorization ? verifySessionToken(authHeader) : null;

    if (requireAuth && !sess) {
      return {
        error: Response.json(
          { status: "unauthorized", detail: "Sign in required." },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    if (hasAuthorization && !sess) {
      return {
        error: Response.json(
          { status: "unauthorized", detail: "Invalid or expired session." },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }

    try {
      const dayKey = new Date().toISOString().slice(0, 10);
      const ip = getEdgeClientIp(request);
      const actorKey = sess ? `uid:${sess.uid}` : `ip:${ip}`;
      const limit = sess ? authenticatedLimit : guestLimit;
      const windowRes = await hitSlidingWindow(`pf:rl:${endpoint}:${actorKey}`, limit, windowSec);
      if (!windowRes.allowed) {
        return {
          error: Response.json(
            { status: "rate_limited", detail: rateLimitDetail },
            {
              status: 429,
              headers: { "Cache-Control": "no-store", "Retry-After": String(windowRes.retryAfter) },
            }
          ),
        };
      }

      if (dailyCaps) {
        const usesIpDailyLimit = ipDailyLimit > 0 && (!sess || sess.provider === "credentials");
        const dailyLimit = usesIpDailyLimit ? ipDailyLimit : !sess ? guestDailyLimit : 0;
        if (dailyLimit > 0) {
          const dailyCap = usesIpDailyLimit
            ? ipDailyLimit
            : Math.max(
                1,
                Number(process.env.EDGE_GUEST_DAILY_CAP || guestDailyLimit) || guestDailyLimit
              );
          const ipDailyRes = await hitCounter(
            `pf:gday:${endpoint}:${ip}:${dayKey}`,
            dailyCap,
            86400
          );
          if (!ipDailyRes.allowed) {
            return {
              error: Response.json(
                {
                  status: "rate_limited",
                  detail: usesIpDailyLimit
                    ? ipDailyLimitDetail
                    : "Guest daily chat limit reached. Sign in to continue.",
                },
                {
                  status: 429,
                  headers: {
                    "Cache-Control": "no-store",
                    "Retry-After": String(ipDailyRes.retryAfter),
                  },
                }
              ),
            };
          }
        }

        const dailyCap = Math.max(
          1,
          Number(process.env.EDGE_DAILY_CAP || EDGE_DAILY_CAP_DEFAULT) || EDGE_DAILY_CAP_DEFAULT
        );
        const globalRes = await hitCounter(`pf:daily:${dayKey}`, dailyCap, 86400);
        if (!globalRes.allowed) {
          return {
            error: Response.json(
              { status: "rate_limited", detail: "Daily edge capacity reached. Please try again tomorrow." },
              {
                status: 429,
                headers: {
                  "Cache-Control": "no-store",
                  "Retry-After": String(globalRes.retryAfter),
                },
              }
            ),
          };
        }
      }

      return { sess };
    } catch {
      return {
        error: Response.json(
          { status: "unavailable", detail: "Rate limit service unavailable. Please retry." },
          { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } }
        ),
      };
    }
  };
}


/**
 * Strips emoji code points and speech-breaking markdown characters in a single normalized pass.
 */
export function stripSpeechFormatting(text, includeTtsSymbols = false) {
  const cleaned = String(text || "").replace(
    /[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g,
    " "
  );
  const stripped = includeTtsSymbols
    ? cleaned.replace(/[*_#`>|~]/g, " ")
    : cleaned.replace(/[*_`~#>]/g, " ");
  return stripped.replace(/\s+/g, " ").trim();
}
