const keyCooldownUntil = new Map();
let preferredKey = "";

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
    const payload = await request.json().catch(() => ({}));
    const requestedAttempt = Number(payload?.attempt);
    const attempt = Number.isInteger(requestedAttempt)
      ? Math.max(0, Math.min(requestedAttempt, 4))
      : 0;
    const candidates = getKeyCandidates();
    // A bounded client retry can start from the next configured key after a
    // Live WebSocket handshake fails, without ever exposing a permanent key.
    const keys = candidates.length
      ? candidates.map((_, index) => candidates[(index + attempt) % candidates.length])
      : [];
    if (keys.length === 0) {
      return Response.json(
        { status: "unavailable", detail: "GEMINI_API_KEY not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    const nowMs = Date.now();
    const expireTime = new Date(nowMs + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(nowMs + 2 * 60 * 1000).toISOString();

    for (const apiKey of keys) {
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
            markKeyRateLimited(apiKey, 45000);
            console.warn(`[edge-live-token] HTTP 429; rotating candidate ${keys.indexOf(apiKey) + 1}/${keys.length}.`);
            continue;
          }
          if (resp.status === 401 || resp.status === 403 || (resp.status === 400 && /api key not valid/i.test(errTxt))) {
            markKeyRateLimited(apiKey, 3600000);
            console.warn(`[edge-live-token] HTTP ${resp.status}; skipping candidate ${keys.indexOf(apiKey) + 1}/${keys.length}.`);
            continue;
          }
          console.warn(`[edge-live-token] HTTP ${resp.status}: ${errTxt.slice(0, 160)}`);
          continue;
        }

        const data = await resp.json();
        const tokenName = typeof data?.name === "string" ? data.name.trim() : "";
        if (tokenName) {
          preferredKey = apiKey;
          return Response.json(
            {
              status: "ok",
              token: tokenName,
              model: "models/gemini-3.8-live",
              ws_url:
                "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained",
              expire_time: expireTime,
            },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch (err) {
        console.warn("[edge-live-token] retry notice:", err?.name || "request_failed");
      }
    }

    return Response.json(
      { status: "unavailable", detail: "Could not mint Live API ephemeral token." },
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
