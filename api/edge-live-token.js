import { FALLBACK_LIVE_MODEL, PRIMARY_LIVE_MODEL } from "./_models.js";
import {
  createEdgeRateLimiter,
  createGeminiKeyPool,
  handleEdgeOptions as OPTIONS,
} from "./_shared.js";

const keyPool = createGeminiKeyPool(60000);
const guardRequest = createEdgeRateLimiter({
  endpoint: "edge-live-token",
  windowSec: 60,
  rateLimitDetail: "Too many Live token requests. Please slow down.",
});

export { OPTIONS };

/**
 * Mints a single-use, short-lived Gemini Live API Ephemeral Token.
 * Requires a verified signed session (5 requests/min per user + daily cap).
 */
export async function POST(request) {
  try {
    const { error, sess } = await guardRequest(request, {
      requireAuth: true,
      authenticatedLimit: 8,
    });
    if (error) return error;
    if (sess.provider === "credentials") {
      return Response.json(
        { status: "forbidden", detail: "Sign in with Google or GitHub to use voice." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const payload = await request.json().catch(() => ({}));
    const requestedStartIndex = Number(payload?.startIndex);
    const startIndex = Number.isSafeInteger(requestedStartIndex)
      ? Math.max(0, requestedStartIndex)
      : 0;

    const {
      candidates: keys,
      total,
      retryAfterSeconds,
    } = keyPool.getRotatedHealthyCandidates(startIndex);

    if (total === 0) {
      return Response.json(
        {
          status: "unavailable",
          detail: "Gemini Live API keys are not configured.",
        },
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
        const resp = await fetch(
          "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
          {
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
          }
        );

        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");

          if (resp.status === 429) {
            const retryHeader = Number(resp.headers.get("retry-after"));
            const cooldownMs =
              Number.isFinite(retryHeader) && retryHeader > 0
                ? Math.min(retryHeader * 1000, 5 * 60 * 1000)
                : 60000;

            keyPool.markRateLimited(apiKey, cooldownMs);
            console.warn(
              `[edge-live-token] HTTP 429; rotating candidate ${candidate.index + 1}/${total}.`
            );
            continue;
          }

          if (
            resp.status === 401 ||
            resp.status === 403 ||
            (resp.status === 400 && /api key not valid/i.test(errTxt))
          ) {
            keyPool.markRateLimited(apiKey, 3600000);
            console.warn(
              `[edge-live-token] HTTP ${resp.status}; skipping candidate ${candidate.index + 1}/${total}.`
            );
            continue;
          }

          console.warn(
            `[edge-live-token] HTTP ${resp.status}: ${errTxt.slice(0, 160)}`
          );
          continue;
        }

        const data = await resp.json();
        const tokenName =
          typeof data?.name === "string" ? data.name.trim() : "";

        if (tokenName) {
          return Response.json(
            {
              status: "ok",
              token: tokenName,
              model: `models/${PRIMARY_LIVE_MODEL}`,
              fallback_models: [
                `models/${PRIMARY_LIVE_MODEL}`,
                `models/${FALLBACK_LIVE_MODEL}`,
              ],
              ws_url:
                "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained",
              expire_time: expireTime,
              next_key_index: (candidate.index + 1) % total,
            },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch (err) {
        console.warn(
          "[edge-live-token] retry notice:",
          err?.name || "request_failed"
        );
      }
    }

    return Response.json(
      {
        status: "unavailable",
        detail: "Could not mint Live API ephemeral token from the available keys.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error(
      "[edge-live-token] Unhandled error:",
      err?.message || err
    );
    return Response.json(
      { status: "error", detail: "Internal ephemeral token error." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
