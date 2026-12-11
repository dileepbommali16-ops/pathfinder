const keyCooldownUntil = new Map();

function markKeyRateLimited(apiKey, cooldownMs = 60000) {
  if (!apiKey) return;
  const until = Date.now() + cooldownMs;
  if (until > (keyCooldownUntil.get(apiKey) || 0)) {
    keyCooldownUntil.set(apiKey, until);
  }
}

function getKeyCandidates(startIndex = 0) {
  const seen = new Map();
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
      if (cleaned && !seen.has(cleaned)) seen.set(cleaned, seen.size);
    }
  }

  const entries = Array.from(seen, ([key, index]) => ({ key, index }));
  if (entries.length === 0) return { candidates: [], total: 0, retryAfterSeconds: 0 };

  const offset = ((startIndex % entries.length) + entries.length) % entries.length;
  const rotated = entries.map((_, index) => entries[(index + offset) % entries.length]);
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
}

function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    // Use the canonical request URL host; do not trust caller-supplied forwarding headers.
    const requestHost = requestUrl.host.toLowerCase();

    return (
      originUrl.protocol === "https:" &&
      originUrl.host.toLowerCase() === requestHost
    );
  } catch {
    return false;
  }
}


// --- Request guard: same-origin browser calls only + best-effort per-IP rate limit ---
const RATE_WINDOW_MS = 60000;
const rateBuckets = new Map();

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


export async function OPTIONS() {
  return new Response(null, { status: 204 });
}

/**
 * Mints a single-use, short-lived Gemini Live API Ephemeral Token (v1beta/auth_tokens)
 * so browsers connect directly to models/gemini-3.8-live with zero API key exposure
 * and zero Render-Singapore geo-blocking.
 */
export async function POST(request) {
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json(
        { status: "forbidden", detail: "Same-origin request required." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (isRateLimited(request, 10)) {
      return Response.json(
        { status: "rate_limited", detail: "Too many token requests. Please slow down." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } }
      );
    }

    const payload = await request.json().catch(() => ({}));
    const requestedStartIndex = Number(payload?.startIndex);
    const startIndex = Number.isSafeInteger(requestedStartIndex)
      ? Math.max(0, requestedStartIndex)
      : 0;
    const { candidates: keys, total, retryAfterSeconds } = getKeyCandidates(startIndex);

    if (total === 0) {
      return Response.json(
        { status: "unavailable", detail: "Gemini Live API keys are not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (keys.length === 0) {
      return Response.json(
        {
          status: "unavailable",
          detail: "All configured Gemini Live keys are temporarily cooling down.",
          retry_after_seconds: retryAfterSeconds,
        },
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(retryAfterSeconds || 60),
          },
        }
      );
    }

    const nowMs = Date.now();
    const expireTime = new Date(nowMs + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(nowMs + 2 * 60 * 1000).toISOString();

    for (const candidate of keys) {
      const apiKey = candidate.key;
      try {
        const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          signal: AbortSignal.timeout(4500),
          body: JSON.stringify({
            uses: 1,
            expireTime,
            newSessionExpireTime,
          }),
        });

        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");
          if (resp.status === 429) {
            const retryHeader = Number(resp.headers.get("retry-after"));
            const cooldownMs = Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(retryHeader * 1000, 5 * 60 * 1000)
              : 60000;
            markKeyRateLimited(apiKey, cooldownMs);
            console.warn(`[edge-live-token] HTTP 429; rotating candidate ${candidate.index + 1}/${total}.`);
            continue;
          }
          if (
            resp.status === 401 ||
            resp.status === 403 ||
            (resp.status === 400 && /api key not valid/i.test(errTxt))
          ) {
            markKeyRateLimited(apiKey, 3600000);
            console.warn(`[edge-live-token] HTTP ${resp.status}; skipping candidate ${candidate.index + 1}/${total}.`);
            continue;
          }
          console.warn(`[edge-live-token] HTTP ${resp.status}: ${errTxt.slice(0, 160)}`);
          continue;
        }

        const data = await resp.json();
        const tokenName = typeof data?.name === "string" ? data.name.trim() : "";
        if (tokenName) {
          return Response.json(
            {
              status: "ok",
              token: tokenName,
              model: "models/gemini-3.8-live",
              ws_url:
                "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained",
              expire_time: expireTime,
              next_key_index: (candidate.index + 1) % total,
            },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch (err) {
        console.warn("[edge-live-token] retry notice:", err?.name || "request_failed");
      }
    }

    return Response.json(
      { status: "unavailable", detail: "Could not mint Live API ephemeral token from the available keys." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[edge-live-token] Unhandled error:", err?.message || err);
    return Response.json(
      { status: "error", detail: "Internal ephemeral token error." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
