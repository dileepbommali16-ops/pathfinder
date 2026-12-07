const keyCooldownUntil = new Map();

function markKeyRateLimited(apiKey, cooldownMs = 45000) {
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
    for (const part of String(rawEnv).split(/[,;\\r\\n]+/)) {
      const cleaned = part.trim();
      if (cleaned && !seen.has(cleaned)) seen.set(cleaned, seen.size);
    }
  }

  const entries = Array.from(seen, ([key, index]) => ({ key, index }));
  if (entries.length === 0) return [];

  const offset = ((Math.trunc(startIndex) % entries.length) + entries.length) % entries.length;
  const rotated = entries.map((_, index) => entries[(index + offset) % entries.length]);
  const now = Date.now();
  const healthy = [];
  const cooled = [];

  for (const entry of rotated) {
    const until = keyCooldownUntil.get(entry.key) || 0;
    if (until <= now) {
      keyCooldownUntil.delete(entry.key);
      healthy.push(entry);
    } else {
      cooled.push({ ...entry, until });
    }
  }

  cooled.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooled];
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
    const requestedStartIndex = Number(payload?.startIndex);
    const startIndex = Number.isInteger(requestedStartIndex)
      ? Math.max(0, requestedStartIndex)
      : 0;
    const keys = getKeyCandidates(startIndex);
    if (keys.length === 0) {
      return Response.json(
        { status: "unavailable", detail: "GEMINI_API_KEY not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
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
            markKeyRateLimited(apiKey, 45000);
            console.warn(`[edge-live-token] HTTP 429; rotating candidate ${candidate.index + 1}/${keys.length}.`);
            continue;
          }
          if (resp.status === 401 || resp.status === 403 || (resp.status === 400 && /api key not valid/i.test(errTxt))) {
            markKeyRateLimited(apiKey, 3600000);
            console.warn(`[edge-live-token] HTTP ${resp.status}; skipping candidate ${candidate.index + 1}/${keys.length}.`);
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
              next_key_index: (candidate.index + 1) % keys.length,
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
