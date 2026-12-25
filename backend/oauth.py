import asyncio
import base64
import hashlib
import hmac
import json
import os
from collections import OrderedDict
import time
import secrets
import logging
import re
import urllib.parse
from typing import Dict, Any, Optional, List
import httpx
from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse, JSONResponse

from backend.models import UserSession, OAuthUrlsResponse
from backend.database import get_user_profile_by_email

logger = logging.getLogger("pathfinder.oauth")

# Expiry for OAuth CSRF state parameter (10 minutes)
STATE_EXPIRY_SECONDS = 600
ONE_TIME_CODE_EXPIRY_SECONDS = 60
# OAuth session tokens are self-contained signed tokens valid for 7 days
SESSION_EXPIRY_SECONDS = 7 * 24 * 60 * 60
SIGNED_SESSION_PREFIX = "pf1."

# Explicit network budget for provider calls: 5s to connect, 10s overall per request
HTTP_TIMEOUT = httpx.Timeout(10.0, connect=5.0)

# Best-effort replay protection for signed state nonces (state itself is stateless/signed)
_used_state_nonces: Dict[str, float] = {}

# One-time OAuth exchange codes: code -> { session_token, created_at }
_oauth_one_time_codes: Dict[str, Dict[str, Any]] = {}

# Best-effort revocation list for signed OAuth sessions (token -> expiry)
_revoked_session_tokens: Dict[str, float] = {}

# Active server-managed session store (shared with api.py), bounded LRU cache
MAX_ACTIVE_SESSIONS = 10_000
SESSION_INACTIVITY_SECONDS = 1800
_active_sessions: "OrderedDict[str, UserSession]" = OrderedDict()


def store_active_session(token: str, session: UserSession) -> None:
    """Store an active session with inactivity eviction and bounded LRU capacity."""
    if not token:
        return
    now = time.time()
    session.last_active_at = session.last_active_at or now
    # Evict expired entries from the oldest side first
    expired = [
        k for k, s in list(_active_sessions.items())
        if s.last_active_at and (now - s.last_active_at > SESSION_INACTIVITY_SECONDS)
    ]
    for k in expired:
        _active_sessions.pop(k, None)

    try:
        _active_sessions.move_to_end(token)
    except KeyError:
        logger.debug("Ignored exception in oauth", exc_info=True)
    _active_sessions[token] = session
    while len(_active_sessions) > MAX_ACTIVE_SESSIONS:
        try:
            _active_sessions.popitem(last=False)
        except KeyError:
            break
# Compatibility state tracking for older test suites
_oauth_states: Dict[str, Any] = {}

oauth_router = APIRouter(prefix="/api/auth", tags=["OAuth"])


# -----------------------------------------------------------------------------
# STEP TIMING LOGS (never log secrets, auth codes, tokens or state values)
# -----------------------------------------------------------------------------

class _StepTimer:
    """Logs each OAuth step with elapsed milliseconds since the request began."""

    def __init__(self, provider: str, phase: str):
        self.provider = provider
        self.phase = phase
        self._t0 = time.perf_counter()

    def step(self, name: str, **info: Any) -> None:
        elapsed_ms = int((time.perf_counter() - self._t0) * 1000)
        extra = " ".join(f"{k}={v}" for k, v in info.items())
        logger.info(f"[oauth:{self.provider}:{self.phase}] step={name} elapsed_ms={elapsed_ms} {extra}".rstrip())


def _sanitize_log_value(value: Any, max_len: int = 120) -> str:
    """Strip CR/LF and unsafe characters so HTTP parameters cannot forge log lines."""
    single_line = str(value or "").replace("\r", " ").replace("\n", " ")
    cleaned = re.sub(r"[^A-Za-z0-9_.:-]", "_", single_line).strip("_")
    return cleaned[:max_len] or "unknown"


# -----------------------------------------------------------------------------
# SIGNED TOKEN HELPERS (HMAC-SHA256 keyed with JWT_SECRET)
# -----------------------------------------------------------------------------

_FALLBACK_SECRET = secrets.token_bytes(32)
_warned_missing_secret = False


def validate_production_jwt_secret() -> None:
    """Fail fast in production when JWT_SECRET is not configured."""
    env = os.getenv("ENVIRONMENT", "").strip().lower()
    if env == "production" and not os.getenv("JWT_SECRET", "").strip():
        raise RuntimeError(
            "JWT_SECRET environment variable must be set when ENVIRONMENT=production."
        )


def _signing_key() -> bytes:
    global _warned_missing_secret
    secret = os.getenv("JWT_SECRET", "").strip()
    if secret:
        return secret.encode("utf-8")
    validate_production_jwt_secret()
    if not _warned_missing_secret:
        _warned_missing_secret = True
        logger.warning("[oauth] JWT_SECRET is not set: signed state/sessions will not survive a restart. Set JWT_SECRET.")
    return _FALLBACK_SECRET


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign_payload(purpose: str, payload: Dict[str, Any]) -> str:
    """Creates '<body>.<signature>'. The purpose is mixed into the MAC so tokens cannot be cross-used."""
    body = _b64e(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(_signing_key(), f"{purpose}.{body}".encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64e(sig)}"


def _verify_payload(purpose: str, token: Optional[str]) -> Optional[Dict[str, Any]]:
    """Returns the payload if the signature is valid and the token has not expired."""
    if not token or token.count(".") != 1:
        return None
    try:
        body, sig = token.split(".")
        expected = hmac.new(_signing_key(), f"{purpose}.{body}".encode("ascii"), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _b64d(sig)):
            return None
        payload = json.loads(_b64d(body).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict) or payload.get("exp", 0) < time.time():
        return None
    return payload


def create_signed_session_token(user_id: str, username: str, email: str, provider: str) -> str:
    """Self-contained OAuth session token. Role is always 'student' and never encoded as admin."""
    payload = {
        "uid": user_id,
        "usr": username,
        "eml": email,
        "prv": provider,
        "exp": int(time.time()) + SESSION_EXPIRY_SECONDS,
    }
    return SIGNED_SESSION_PREFIX + _sign_payload("session", payload)


def verify_signed_session_token(token: Optional[str]) -> Optional[UserSession]:
    """Rebuilds a student UserSession from a signed token (works after restarts / cold starts)."""
    if not token or not token.startswith(SIGNED_SESSION_PREFIX):
        return None
    now = time.time()
    if _revoked_session_tokens.get(token, 0) > now:
        return None
    payload = _verify_payload("session", token[len(SIGNED_SESSION_PREFIX):])
    if not payload:
        return None
    raw_prv = str(payload.get("prv") or "").strip().lower()
    if raw_prv not in ("google", "github", "credentials"):
        return None
    email = str(payload.get("eml") or "candidate@pathfinder.ai")
    from backend.owner_profile import is_owner_user
    owner_verified = raw_prv in ("google", "github") and is_owner_user(email=email, provider=raw_prv)
    return UserSession(
        user_id=str(payload.get("uid") or "usr_oauth"),
        username=str(payload.get("usr") or "Student"),
        email=email,
        role="student",  # Signed sessions are never admin
        auth_provider=raw_prv,
        is_authenticated=True,
        is_owner=owner_verified,
        token=token,
    )


def revoke_signed_session_token(token: Optional[str]) -> None:
    """Best-effort server-side revocation for signed sessions (used by logout)."""
    if not token or not token.startswith(SIGNED_SESSION_PREFIX):
        return
    now = time.time()
    for k in [k for k, exp in _revoked_session_tokens.items() if exp <= now]:
        _revoked_session_tokens.pop(k, None)
    _revoked_session_tokens[token] = now + SESSION_EXPIRY_SECONDS


# -----------------------------------------------------------------------------
# ORIGIN / URL RESOLUTION
# -----------------------------------------------------------------------------

_DEFAULT_DEPLOYED_FRONTEND = "https://pathfinder-client-fzom.vercel.app"
_LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")
_DEV_LOCAL_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://[::1]:5173",
)
_PROD_ALLOWED_HOSTS = (
    "pathfinderdas.me",
    "www.pathfinderdas.me",
    "pathfinder-client-fzom.vercel.app",
    "pathfinder-backend-sg.onrender.com",
)


def _is_production_env() -> bool:
    """Returns True when running with ENVIRONMENT=production."""
    return os.getenv("ENVIRONMENT", "").strip().lower() == "production"


def _origin_key(url: str) -> Optional[tuple[str, str, int]]:
    """Extracts normalized (scheme, hostname, effective_port) for exact origin matching."""
    try:
        parsed = urllib.parse.urlparse(url.strip())
        scheme = (parsed.scheme or "").lower()
        if scheme not in ("http", "https"):
            return None
        hostname = (parsed.hostname or "").lower()
        if not hostname:
            return None
        port = parsed.port or (443 if scheme == "https" else 80)
        return (scheme, hostname, port)
    except Exception:
        return None


def _clean_origin_url(raw_url: Optional[str]) -> str:
    """Sanitizes origin URLs: enforces HTTPS for non-local hosts while preserving HTTP for loopback."""
    if not raw_url:
        return _DEFAULT_DEPLOYED_FRONTEND
    url = str(raw_url).strip().rstrip("/")
    if re.match(r'^[hH]+[tT]+[pP]://', url):
        url = re.sub(r'^[hH]+[tT]+[pP]://', 'http://', url)
    elif re.match(r'^[hH]+[tT]+[pP][sS]://', url):
        url = re.sub(r'^[hH]+[tT]+[pP][sS]://', 'https://', url)
    elif re.match(r'^[tT]+[pP][sS]?://', url):
        url = re.sub(r'^[tT]+[pP][sS]?://', 'https://', url)
    url = re.sub(r'^(https?):/*(?=[^/])', r'\1://', url)
    parsed = urllib.parse.urlparse(url)
    hostname = (parsed.hostname or "").lower()
    if url.startswith("http://") and hostname not in _LOCAL_HOSTS:
        url = "https://" + url[len("http://"):]
    return url.rstrip("/")


def get_allowed_frontend_origins() -> List[str]:
    """Retrieves list of allowlisted frontend origins from the comma-separated FRONTEND_URL env var."""
    raw = os.getenv("FRONTEND_URL", _DEFAULT_DEPLOYED_FRONTEND).strip()
    origins: List[str] = []
    for o in raw.split(","):
        if not o.strip():
            continue
        cleaned = _clean_origin_url(o)
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    if _DEFAULT_DEPLOYED_FRONTEND not in origins:
        origins.append(_DEFAULT_DEPLOYED_FRONTEND)
    return origins if origins else [_DEFAULT_DEPLOYED_FRONTEND]


def _is_allowed_origin(url: Optional[str]) -> bool:
    """Checks whether an origin URL is strictly allowlisted (exact scheme, host, and port)."""
    if not url:
        return False
    clean_url = _clean_origin_url(url)
    key = _origin_key(clean_url)
    if not key:
        return False
    scheme, hostname, port = key

    # Never redirect OAuth credentials to loopback origins in production
    if hostname in _LOCAL_HOSTS:
        if _is_production_env():
            return False
        if any(_origin_key(dev) == key for dev in _DEV_LOCAL_ORIGINS):
            return True

    # Explicit allowlist configured via FRONTEND_URL (exact scheme + host + port)
    for allowed in get_allowed_frontend_origins():
        if _origin_key(allowed) == key:
            return True

    # Verified exact Pathfinder production deployments (no wildcard prefix match to prevent OAuth open redirects)
    if scheme == "https" and port == 443 and hostname in _PROD_ALLOWED_HOSTS:
        return True

    return False


def get_default_frontend_base() -> str:
    """Default redirect target: Vercel frontend production URL."""
    return _DEFAULT_DEPLOYED_FRONTEND


def resolve_frontend_redirect_base(candidate_origin: Optional[str] = None) -> str:
    """
    Returns an allowlisted frontend origin.
    Allows origins that match FRONTEND_URL or trusted deployment domains (*.vercel.app, *.onrender.com).
    Falls back to the default Vercel frontend entry if not matched or empty.
    """
    if candidate_origin:
        clean = _clean_origin_url(candidate_origin.strip().rstrip("/"))
        if _is_allowed_origin(clean):
            return clean
    return get_default_frontend_base()


def _candidate_origin(request: Request, origin_param: Optional[str]) -> Optional[str]:
    """First allowlisted origin among ?origin=, Origin header and Referer; otherwise None."""
    for raw in (origin_param, request.headers.get("origin"), request.headers.get("referer")):
        if not raw:
            continue
        try:
            parsed = urllib.parse.urlparse(raw.strip())
            if parsed.scheme and parsed.netloc:
                candidate = _clean_origin_url(f"{parsed.scheme}://{parsed.netloc}".rstrip("/"))
                if _is_allowed_origin(candidate):
                    return candidate
        except Exception:
            continue
    return None


def _normalize_backend_url(url: str) -> str:
    url = _clean_origin_url(url)
    return url


def get_backend_public_url(request: Request) -> str:
    """
    Returns canonical public URL of this backend service for OAuth callback registration.
    Detects dynamic Render domain from request headers if hosted on onrender.com,
    or falls back to BACKEND_PUBLIC_URL / BACKEND_URL env var, or request.base_url.
    Trailing slashes are stripped and https is forced for non-local hosts.
    """
    # 1. Prefer incoming request host if running on onrender.com
    req_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(":")[0].strip()
    if req_host.endswith(".onrender.com"):
        return f"https://{req_host}"

    # 2. Check explicit environment overrides
    env_backend = os.getenv("BACKEND_PUBLIC_URL", "").strip().rstrip("/")
    if env_backend:
        return _normalize_backend_url(env_backend)
    backend_url = os.getenv("BACKEND_URL", "").strip().rstrip("/")
    if backend_url:
        return _normalize_backend_url(backend_url)

    # 3. Fallback to request base_url
    base = str(request.base_url).rstrip("/")
    proto = request.headers.get("x-forwarded-proto")
    if proto == "https" and base.startswith("http://"):
        base = "https://" + base[len("http://"):]
    return _normalize_backend_url(base)


def redirect_oauth_error(base_frontend: str, user_friendly_message: str) -> RedirectResponse:
    """Safe redirect back to frontend with a sanitized URL-encoded error message."""
    base_frontend = base_frontend.rstrip("/")
    encoded = urllib.parse.quote_plus(user_friendly_message)
    return RedirectResponse(url=f"{base_frontend}/?oauth_error={encoded}", status_code=302)


def build_oauth_frontend_redirect(base_frontend: str, *, oauth_code: Optional[str] = None, oauth_error: Optional[str] = None) -> str:
    """Build a frontend redirect with safe query parameters for OAuth completion or errors."""
    base_frontend = base_frontend.rstrip("/")
    params: Dict[str, str] = {}
    if oauth_code:
        params["oauth_code"] = oauth_code
    if oauth_error:
        params["oauth_error"] = oauth_error
    query = urllib.parse.urlencode(params)
    if query:
        return f"{base_frontend}/?{query}"
    return base_frontend + "/"


def _error_redirect(frontend_base: str, code: str) -> RedirectResponse:
    return RedirectResponse(url=build_oauth_frontend_redirect(frontend_base, oauth_error=code), status_code=302)


# -----------------------------------------------------------------------------
# STATE (stateless, signed) AND ONE-TIME CODES
# -----------------------------------------------------------------------------

def create_oauth_state(provider: str, origin: str) -> str:
    """Creates a signed, stateless CSRF state (provider, origin, random nonce) with a 10-minute expiry."""
    payload = {
        "p": provider,
        "o": origin,
        "n": secrets.token_urlsafe(12),
        "exp": int(time.time()) + STATE_EXPIRY_SECONDS,
    }
    state = _sign_payload("state", payload)
    _oauth_states[state] = payload
    return state


def verify_and_consume_oauth_state(state: Optional[str], expected_provider: str, consume: bool = True) -> Optional[Dict[str, Any]]:
    """
    Validates signature, expiry and provider of the signed state. Returns {'provider', 'origin'} or None.
    When consume is True the nonce is marked used (best-effort replay protection).
    """
    payload = _verify_payload("state", state)
    if not payload or payload.get("p") != expected_provider:
        return None
    nonce = str(payload.get("n") or "")
    now = time.time()
    if consume:
        for k in [k for k, exp in _used_state_nonces.items() if exp <= now]:
            _used_state_nonces.pop(k, None)
        if nonce in _used_state_nonces:
            return None
        _used_state_nonces[nonce] = now + STATE_EXPIRY_SECONDS
    return {"provider": payload.get("p"), "origin": payload.get("o")}


def create_one_time_oauth_code(session_token: str, is_new_user: bool) -> str:
    """Creates a short-lived single-use OAuth exchange code for the frontend."""
    now = time.time()
    expired = [code for code, data in _oauth_one_time_codes.items() if now - data.get("created_at", 0) > ONE_TIME_CODE_EXPIRY_SECONDS]
    for code in expired:
        _oauth_one_time_codes.pop(code, None)

    code = secrets.token_urlsafe(24)
    _oauth_one_time_codes[code] = {
        "session_token": session_token,
        "is_new_user": is_new_user,
        "created_at": now,
    }
    return code


def consume_one_time_oauth_code(code: Optional[str]) -> Optional[Dict[str, Any]]:
    """Consumes and validates a one-time OAuth code."""
    if not code:
        return None
    data = _oauth_one_time_codes.pop(code, None)
    if not data:
        return None
    now = time.time()
    if now - data.get("created_at", 0) > ONE_TIME_CODE_EXPIRY_SECONDS:
        return None
    return data


def _provider_error_summary(resp: httpx.Response) -> str:
    """Safe summary of a provider error response (only error/error_description fields)."""
    try:
        data = resp.json()
        if isinstance(data, dict):
            return f"error={data.get('error')} description={data.get('error_description')}"
    except Exception:
        logger.debug("Ignored non-fatal error", exc_info=True)
    return "unparseable_body"


async def _complete_login(provider: str, username: str, email: str, frontend_base: str, timer: _StepTimer) -> RedirectResponse:
    """Creates a signed student session and a one-time code, then redirects to the frontend."""
    # Stable id for a verified email: reuse the profile this email already owns, else a hash of it.
    # (Previously a fresh random id each login, which split one student across many rows.)
    email_norm = (email or "").strip().lower()
    existing_profile = None
    try:
        # Sync SQLite lookup: run in a worker thread so the event loop is never blocked
        existing_profile = await asyncio.to_thread(get_user_profile_by_email, email_norm)
    except Exception as exc:
        logger.warning(f"[oauth:{provider}] profile lookup failed: {type(exc).__name__}")
    if existing_profile and existing_profile.get("user_id"):
        user_id = str(existing_profile["user_id"])
    elif email_norm and "@" in email_norm:
        user_id = f"usr_{hashlib.sha256(email_norm.encode('utf-8')).hexdigest()[:12]}"
    else:
        user_id = f"usr_{secrets.token_hex(6)}"
    token = create_signed_session_token(user_id, username, email, provider)
    from backend.owner_profile import is_owner_user
    owner_verified = provider in ("google", "github") and is_owner_user(email=email, provider=provider)
    session = UserSession(
        user_id=user_id,
        username=username,
        email=email,
        role="student",  # role is ALWAYS "student" for OAuth (never admin)
        auth_provider=provider,
        is_authenticated=True,
        is_owner=owner_verified,
        token=token,
        last_active_at=time.time(),
    )
    store_active_session(token, session)
    timer.step("session_created")

    is_new_user = existing_profile is None
    oauth_code = create_one_time_oauth_code(token, is_new_user=is_new_user)
    redirect_url = build_oauth_frontend_redirect(frontend_base, oauth_code=oauth_code)
    timer.step("redirect_built", frontend_base=frontend_base, new_user=is_new_user)
    return RedirectResponse(url=redirect_url, status_code=302)


# -----------------------------------------------------------------------------
# STATUS / EXCHANGE ENDPOINTS
# -----------------------------------------------------------------------------

@oauth_router.get("/oauth-urls", response_model=OAuthUrlsResponse)
def get_oauth_urls_endpoint(request: Request):
    """
    Reports whether Google & GitHub OAuth are fully configured (both client ID and secret present),
    and returns the respective /start URLs.
    """
    google_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    google_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    github_id = os.getenv("GITHUB_CLIENT_ID", "").strip()
    github_secret = os.getenv("GITHUB_CLIENT_SECRET", "").strip()

    google_configured = bool(google_id and google_secret)
    github_configured = bool(github_id and github_secret)

    backend_base = get_backend_public_url(request)

    return OAuthUrlsResponse(
        google_configured=google_configured,
        github_configured=github_configured,
        google_url=f"{backend_base}/api/auth/google/start" if google_configured else None,
        github_url=f"{backend_base}/api/auth/github/start" if github_configured else None
    )


@oauth_router.get("/oauth/status")
def oauth_status(request: Request):
    """Configuration check with no secrets: use it to verify what to register in the provider consoles."""
    backend_base = get_backend_public_url(request)
    return {
        "google_configured": bool(os.getenv("GOOGLE_CLIENT_ID", "").strip() and os.getenv("GOOGLE_CLIENT_SECRET", "").strip()),
        "github_configured": bool(os.getenv("GITHUB_CLIENT_ID", "").strip() and os.getenv("GITHUB_CLIENT_SECRET", "").strip()),
        "backend_base_url": backend_base,
        "google_redirect_uri": f"{backend_base}/api/auth/google/callback",
        "github_redirect_uri": f"{backend_base}/api/auth/github/callback",
        "frontend_base_url": get_default_frontend_base(),
        "allowed_frontend_origins": get_allowed_frontend_origins(),
        "jwt_secret_configured": bool(os.getenv("JWT_SECRET", "").strip()),
    }


@oauth_router.post("/oauth/exchange")
@oauth_router.post("/exchange-code")
def exchange_oauth_code(payload: Dict[str, Any]):
    """Consumes a one-time OAuth code and returns the same session payload as a normal login."""
    timer = _StepTimer("any", "exchange")
    code = payload.get("code") if isinstance(payload, dict) else None
    oauth_code_data = consume_one_time_oauth_code(code)
    if not oauth_code_data:
        timer.step("code_invalid_or_expired")
        message = "This sign-in link has expired or was already used. Please sign in again."
        return JSONResponse(status_code=400, content={"success": False, "message": message, "detail": message, "token": ""})

    session_token = oauth_code_data.get("session_token")
    session = _active_sessions.get(session_token) or verify_signed_session_token(session_token)
    if not session or not session.is_authenticated:
        timer.step("session_unverified")
        message = "We could not verify your sign-in. Please sign in again."
        return JSONResponse(status_code=400, content={"success": False, "message": message, "detail": message, "token": ""})

    timer.step("exchange_ok")
    return {
        "success": True,
        "message": "OAuth authentication successful",
        "user": session,
        "token": session_token,
        "is_new_user": oauth_code_data.get("is_new_user", False),
    }


# -----------------------------------------------------------------------------
# GOOGLE OAUTH 2.0 (AUTHORIZATION CODE FLOW)
# -----------------------------------------------------------------------------


@oauth_router.get("/google/start")
def google_oauth_start(request: Request, origin: Optional[str] = None):
    """Initiates standard Google OAuth 2.0 Sign-In."""
    timer = _StepTimer("google", "start")
    frontend_base = resolve_frontend_redirect_base(_candidate_origin(request, origin))
    timer.step("frontend_resolved", frontend_base=frontend_base)

    google_client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    google_client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()

    if not google_client_id or not google_client_secret:
        logger.warning("[Google OAuth] Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET")
        return _error_redirect(frontend_base, "google_not_configured")

    state = create_oauth_state("google", frontend_base)
    timer.step("state_created")
    backend_base = get_backend_public_url(request)
    redirect_uri = f"{backend_base}/api/auth/google/callback"

    params = {
        "client_id": google_client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "prompt": "select_account",
    }
    google_auth_url = f"https://accounts.google.com/o/oauth2/v2/auth?{urllib.parse.urlencode(params)}"
    timer.step("redirect_built", redirect_uri=redirect_uri)
    return RedirectResponse(url=google_auth_url, status_code=302)


@oauth_router.get("/google/callback")
async def google_oauth_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None
):
    """
    Handles Google OAuth 2.0 callback:
    Verifies signed state, exchanges code for tokens, retrieves userinfo, requires verified email,
    and redirects to the frontend with a short-lived one-time code.
    """
    timer = _StepTimer("google", "callback")
    fallback_frontend = get_default_frontend_base()

    if error:
        peek = verify_and_consume_oauth_state(state, "google", consume=False)
        frontend_base = resolve_frontend_redirect_base(peek.get("origin") if peek else None)
        safe_error = _sanitize_log_value(error.replace("\r", " ").replace("\n", " "))
        logger.warning("[Google OAuth] Error received from Google: %s", safe_error)
        timer.step("provider_error", error=safe_error)
        return _error_redirect(frontend_base, "google_cancelled" if error == "access_denied" else "google_failed")

    state_data = verify_and_consume_oauth_state(state, "google")
    if not state_data:
        logger.warning("[Google OAuth] State verification failed (invalid, expired or reused)")
        timer.step("state_invalid")
        return _error_redirect(fallback_frontend, "state_invalid")
    timer.step("state_ok")

    frontend_base = resolve_frontend_redirect_base(state_data.get("origin"))

    if not code:
        logger.warning("[Google OAuth] Authorization code missing in callback")
        return _error_redirect(frontend_base, "google_failed")

    google_client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    google_client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not google_client_id or not google_client_secret:
        return _error_redirect(frontend_base, "google_not_configured")

    backend_base = get_backend_public_url(request)
    redirect_uri = f"{backend_base}/api/auth/google/callback"
    logger.info(f"[Google OAuth] token exchange redirect_uri={redirect_uri}")

    token_payload = {
        "code": code,
        "client_id": google_client_id,
        "client_secret": google_client_secret,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }

    try:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
            token_resp = await client.post("https://oauth2.googleapis.com/token", data=token_payload)
            timer.step("token_exchange", status=token_resp.status_code)
            if token_resp.status_code != 200:
                logger.error(f"[Google OAuth] Token exchange error ({token_resp.status_code}): {_provider_error_summary(token_resp)}")
                return _error_redirect(frontend_base, "google_failed")

            token_json = token_resp.json()
            access_token = token_json.get("access_token")
            if not access_token:
                logger.error("[Google OAuth] Missing access_token in Google response")
                return _error_redirect(frontend_base, "google_failed")

            userinfo_resp = await client.get(
                "https://www.googleapis.com/oauth2/v3/userinfo",
                headers={"Authorization": f"Bearer {access_token}"},
            )
            timer.step("profile_fetch", status=userinfo_resp.status_code)
            if userinfo_resp.status_code != 200:
                logger.error(f"[Google OAuth] Userinfo fetch failed ({userinfo_resp.status_code})")
                return _error_redirect(frontend_base, "google_failed")
            userinfo = userinfo_resp.json()
            if not isinstance(userinfo, dict):
                logger.error("[Google OAuth] Unexpected non-object userinfo payload")
                return _error_redirect(frontend_base, "google_failed")
    except httpx.TimeoutException:
        logger.error("[Google OAuth] Timed out talking to Google")
        timer.step("timeout")
        return _error_redirect(frontend_base, "google_timeout")
    except Exception as exc:
        logger.error(f"[Google OAuth] Network exception during Google OAuth: {type(exc).__name__}")
        return _error_redirect(frontend_base, "google_failed")

    # Strictly enforce boolean True from Google's email_verified claim
    email = userinfo.get("email")
    is_verified = userinfo.get("email_verified") is True
    if not email or not is_verified:
        logger.warning("[Google OAuth] Rejected login: missing or unverified email")
        return _error_redirect(frontend_base, "google_failed")

    username = userinfo.get("name") or userinfo.get("given_name") or email.split("@")[0]
    logger.info(f"[Google OAuth] Authenticated user '{username}' as student session")
    return await _complete_login("google", username, email, frontend_base, timer)


# -----------------------------------------------------------------------------
# GITHUB OAUTH (AUTHORIZATION CODE FLOW)
# -----------------------------------------------------------------------------

_GITHUB_API_HEADERS_BASE = {
    "User-Agent": "Pathfinder-Career-Intelligence",
    "Accept": "application/vnd.github+json",
}


@oauth_router.get("/github/start")
def github_oauth_start(request: Request, origin: Optional[str] = None):
    """
    Initiates GitHub OAuth authorization flow.
    Generates a secure signed state and redirects to GitHub authorize page.
    """
    timer = _StepTimer("github", "start")
    frontend_base = resolve_frontend_redirect_base(_candidate_origin(request, origin))
    timer.step("frontend_resolved", frontend_base=frontend_base)

    github_client_id = os.getenv("GITHUB_CLIENT_ID", "").strip()
    github_client_secret = os.getenv("GITHUB_CLIENT_SECRET", "").strip()

    if not github_client_id or not github_client_secret:
        logger.warning("[GitHub OAuth] Missing GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET")
        return _error_redirect(frontend_base, "github_not_configured")

    state = create_oauth_state("github", frontend_base)
    timer.step("state_created")
    backend_base = get_backend_public_url(request)
    redirect_uri = f"{backend_base}/api/auth/github/callback"

    params = {
        "client_id": github_client_id,
        "redirect_uri": redirect_uri,
        "scope": "read:user user:email",
        "state": state
    }
    github_auth_url = f"https://github.com/login/oauth/authorize?{urllib.parse.urlencode(params)}"
    timer.step("redirect_built", redirect_uri=redirect_uri)
    return RedirectResponse(url=github_auth_url, status_code=302)


@oauth_router.get("/github/callback")
async def github_oauth_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None
):
    """
    Handles GitHub OAuth callback:
    Verifies signed state, exchanges code for access token with Accept: application/json,
    fetches user and verified primary email, and redirects with a one-time code.
    """
    timer = _StepTimer("github", "callback")
    fallback_frontend = get_default_frontend_base()

    if error:
        peek = verify_and_consume_oauth_state(state, "github", consume=False)
        frontend_base = resolve_frontend_redirect_base(peek.get("origin") if peek else None)
        safe_error = _sanitize_log_value(error.replace("\r", " ").replace("\n", " "))
        logger.warning("[GitHub OAuth] Error received from GitHub: %s", safe_error)
        timer.step("provider_error", error=safe_error)
        return _error_redirect(frontend_base, "github_cancelled" if error == "access_denied" else "github_failed")

    state_data = verify_and_consume_oauth_state(state, "github")
    if not state_data:
        logger.warning("[GitHub OAuth] State verification failed (invalid, expired or reused)")
        timer.step("state_invalid")
        return _error_redirect(fallback_frontend, "state_invalid")
    timer.step("state_ok")

    frontend_base = resolve_frontend_redirect_base(state_data.get("origin"))

    if not code:
        logger.warning("[GitHub OAuth] Authorization code missing in callback")
        return _error_redirect(frontend_base, "github_failed")

    github_client_id = os.getenv("GITHUB_CLIENT_ID", "").strip()
    github_client_secret = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
    if not github_client_id or not github_client_secret:
        return _error_redirect(frontend_base, "github_not_configured")

    backend_base = get_backend_public_url(request)
    redirect_uri = f"{backend_base}/api/auth/github/callback"
    logger.info(f"[GitHub OAuth] token exchange redirect_uri={redirect_uri}")

    token_payload = {
        "client_id": github_client_id,
        "client_secret": github_client_secret,
        "code": code,
        "redirect_uri": redirect_uri,
    }

    try:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
            token_resp = await client.post(
                "https://github.com/login/oauth/access_token",
                data=token_payload,
                headers={"Accept": "application/json", "User-Agent": _GITHUB_API_HEADERS_BASE["User-Agent"]}
            )
            timer.step("token_exchange", status=token_resp.status_code)
            if token_resp.status_code != 200:
                logger.error(f"[GitHub OAuth] Token exchange error ({token_resp.status_code}): {_provider_error_summary(token_resp)}")
                return _error_redirect(frontend_base, "github_failed")

            token_data = token_resp.json()
            # GitHub can answer HTTP 200 with an error body (bad_verification_code, redirect_uri_mismatch, ...)
            if not isinstance(token_data, dict) or token_data.get("error"):
                logger.error(
                    f"[GitHub OAuth] Token exchange rejected: error={token_data.get('error') if isinstance(token_data, dict) else 'invalid'} "
                    f"description={token_data.get('error_description') if isinstance(token_data, dict) else ''}"
                )
                return _error_redirect(frontend_base, "github_failed")
            access_token = token_data.get("access_token")
            if not access_token:
                logger.error("[GitHub OAuth] Missing access_token in response")
                return _error_redirect(frontend_base, "github_failed")

            api_headers = {**_GITHUB_API_HEADERS_BASE, "Authorization": f"Bearer {access_token}"}

            # Fetch user profile
            user_resp = await client.get("https://api.github.com/user", headers=api_headers)
            timer.step("profile_fetch", status=user_resp.status_code)
            if user_resp.status_code != 200:
                logger.error(f"[GitHub OAuth] User profile fetch failed ({user_resp.status_code})")
                return _error_redirect(frontend_base, "github_failed")

            user_data = user_resp.json()
            login = user_data.get("login") or "github_user"
            username = user_data.get("name") or login
            # Only trust a GitHub email that is BOTH primary and verified from /user/emails.
            # Never trust the unverified public profile `email` field.
            # On timeout, non-200 response, or malformed JSON, return a retryable login error
            # rather than substituting a noreply address that could select a different account.
            emails_resp = await client.get("https://api.github.com/user/emails", headers=api_headers)
            timer.step("email_fetch", status=emails_resp.status_code)
            if emails_resp.status_code != 200:
                logger.error(f"[GitHub OAuth] Email fetch failed ({emails_resp.status_code})")
                return _error_redirect(frontend_base, "github_failed")

            try:
                emails_list = emails_resp.json()
            except ValueError as exc:
                logger.error(f"[GitHub OAuth] Invalid JSON from /user/emails: {type(exc).__name__}")
                return _error_redirect(frontend_base, "github_failed")

            if not isinstance(emails_list, list):
                logger.error("[GitHub OAuth] Unexpected non-list payload from /user/emails")
                return _error_redirect(frontend_base, "github_failed")

            email = next(
                (
                    e.get("email")
                    for e in emails_list
                    if isinstance(e, dict) and e.get("primary") is True and e.get("verified") is True
                ),
                None,
            )

            # Fallback only when /user/emails succeeded (HTTP 200 + valid list) with no qualifying email
            if not email:
                email = f"{login}@users.noreply.github.com"
    except httpx.TimeoutException:
        logger.error("[GitHub OAuth] Timed out talking to GitHub")
        timer.step("timeout")
        return _error_redirect(frontend_base, "github_timeout")
    except Exception as exc:
        logger.error(f"[GitHub OAuth] Network exception during GitHub OAuth: {type(exc).__name__}")
        return _error_redirect(frontend_base, "github_failed")

    logger.info(f"[GitHub OAuth] Authenticated user '{username}' as student session")
    return await _complete_login("github", username, email, frontend_base, timer)
