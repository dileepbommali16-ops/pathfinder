"""
APIs & Security: Authentication & Session Management Router
Provides secure credentials authentication, token revocation, user verification,
and protected administrative telemetry.
"""

import os
import re
import hmac
import time
import hashlib
import secrets
from typing import Optional
from fastapi import APIRouter, Request, HTTPException, Header, Depends

from backend.models import UserSession, LoginRequest, LoginResponse
from backend.security import (
    rate_limiter,
    get_client_ip,
    get_session_or_client_key,
    sanitize_user_input,
    log_admin_action,
    check_bot_protection
)
from backend.oauth import (
    _active_sessions,
    create_signed_session_token,
    store_active_session,
    verify_signed_session_token,
    revoke_signed_session_token,
)
from backend.data_service import get_placement_df
from backend.database import CREDENTIALS_USER_PREFIX
from backend.logging_config import logger
import logging

logger = logging.getLogger(__name__)

auth_router = APIRouter(tags=["Authentication & Sessions"])


def get_current_user(authorization: Optional[str] = Header(None)) -> UserSession:
    """Server-side session resolution: never trusts frontend user IDs or client-claimed roles."""
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split("Bearer ", 1)[-1].strip()

    now = time.time()
    session = _active_sessions.get(token) if token else None
    if session is not None:
        # Inactivity check: 30 minutes (1800 seconds)
        if session.last_active_at and (now - session.last_active_at > 1800):
            _active_sessions.pop(token, None)
            revoke_signed_session_token(token)
            return UserSession(
                user_id="usr_anonymous",
                username="Student Candidate",
                email="candidate@pathfinder.ai",
                role="student",
                auth_provider="credentials",
                is_authenticated=False
            )
        session.last_active_at = now
        if hasattr(_active_sessions, "move_to_end"):
            try:
                _active_sessions.move_to_end(token)
            except KeyError:
                logger.debug("Ignored exception in auth_router", exc_info=True)
        return session

    signed_session = verify_signed_session_token(token)
    if signed_session:
        signed_session.last_active_at = now
        store_active_session(token, signed_session)
        return signed_session

    return UserSession(
        user_id="usr_anonymous",
        username="Student Candidate",
        email="candidate@pathfinder.ai",
        role="student",
        auth_provider="credentials",
        is_authenticated=False
    )


def require_authenticated(user: UserSession = Depends(get_current_user)) -> UserSession:
    """Enforces server-side authentication check."""
    if not user.is_authenticated:
        raise HTTPException(status_code=401, detail="Authentication required to perform this action.")
    return user


def require_admin(user: UserSession = Depends(require_authenticated)) -> UserSession:
    """Enforces server-side administrator role check."""
    if user.role != "admin":
        logger.warning(
            f"[AUTHORIZATION 403] Non-admin user '{user.user_id}' with role '{user.role}' attempted to access admin endpoint"
        )
        raise HTTPException(
            status_code=403,
            detail="Forbidden: Administrator privileges required to access this resource."
        )
    return user


_DEVICE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{16,128}$")


def _credentials_user_id(email_norm: str, device_key: Optional[str]) -> str:
    """Device-bound id for password-less logins; random (one-off) when no valid device key is sent."""
    key = (device_key or "").strip()
    if not email_norm or email_norm == "candidate@pathfinder.ai" or not _DEVICE_KEY_RE.match(key):
        return f"{CREDENTIALS_USER_PREFIX}{secrets.token_hex(8)}"
    from backend.config.settings import get_settings
    secret = (get_settings().jwt_secret or "").encode("utf-8")
    digest = hmac.new(secret, f"{email_norm}|{key}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{CREDENTIALS_USER_PREFIX}{digest[:20]}"


@auth_router.post("/api/auth/login", response_model=LoginResponse)
def login_endpoint(payload: LoginRequest, request: Request):
    """Enforces login rate limiting, bot protection, and creates authenticated user session."""
    # Bot Protection / Honeypot verification
    if not check_bot_protection(payload.honeypot):
        logger.warning(f"[BOT BLOCKED] Automated bot trap triggered on login from IP: {get_client_ip(request)}")
        raise HTTPException(
            status_code=400,
            detail="Automated submission detected. Request rejected."
        )

    client_ip = get_client_ip(request)
    session_key = get_session_or_client_key(request, user_hint=payload.email or payload.username)
    allowed, _ = rate_limiter.check(f"login:{session_key}", max_requests=60, window_seconds=60)
    ip_burst_ok, _ = rate_limiter.check(f"login_burst:{client_ip}", max_requests=300, window_seconds=60)
    if not allowed or not ip_burst_ok:
        raise HTTPException(
            status_code=429,
            detail="Too many authentication attempts. Please wait 60 seconds before trying again."
        )

    username = sanitize_user_input(payload.username, max_length=64)
    if not username:
        raise HTTPException(status_code=400, detail="Username or email is required")

    email = sanitize_user_input(payload.email, max_length=128) if payload.email else (username if "@" in username else f"{username.lower()}@pathfinder.ai")
    admin_header = request.headers.get("x-admin-key") or request.headers.get("X-Admin-Key") or ""
    configured_key = os.getenv("ADMIN_KEY", "").strip()
    is_admin = bool(
        configured_key
        and admin_header
        and hmac.compare_digest(admin_header.encode("utf-8"), configured_key.encode("utf-8"))
    )
    role = "admin" if is_admin else "student"
    email_norm = (email or "").strip().lower()
    # This login has no password, so an email alone must never unlock an existing account.
    # A returning student keeps their profile only from the same browser: the client sends a
    # random device_key it stores locally, and the id is an HMAC of email + that key.
    # Anyone typing the same email elsewhere gets a different, empty profile.
    # Verified identities (Google/GitHub OAuth) use a separate id space (see oauth._complete_login).
    stable_user_id = _credentials_user_id(email_norm, payload.device_key)
    token = create_signed_session_token(
        stable_user_id,
        username,
        email,
        provider="credentials",
    )

    session = UserSession(
        user_id=stable_user_id,
        username=username,
        email=email,
        role=role,
        auth_provider="credentials",
        is_authenticated=True,
        is_owner=False,
        token=token,
        last_active_at=time.time(),
    )
    store_active_session(token, session)
    return LoginResponse(
        success=True,
        message="Authentication successful",
        user=session,
        token=token
    )


@auth_router.post("/api/auth/logout")
def logout_endpoint(authorization: Optional[str] = Header(None)):
    """Revokes session token server-side immediately."""
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split("Bearer ", 1)[-1].strip()
    if token and token in _active_sessions:
        del _active_sessions[token]
    revoke_signed_session_token(token)
    return {"success": True, "message": "Logged out successfully and session revoked"}


@auth_router.get("/api/auth/me", response_model=UserSession)
def auth_me_endpoint(user: UserSession = Depends(require_authenticated)):
    """Returns currently authenticated user session."""
    return user


@auth_router.get("/api/admin/system-stats")
def get_system_stats(admin_user: UserSession = Depends(require_admin)):
    """Protected Admin endpoint: reports infrastructure, active sessions, and cohort metrics."""
    # Point 12: Log admin privileged action
    log_admin_action(
        admin_identifier=admin_user.username,
        action="GET_SYSTEM_STATS",
        target="infrastructure_telemetry",
        details={"user_id": admin_user.user_id, "role": admin_user.role}
    )
    df = get_placement_df()
    return {
        "status": "operational",
        "admin_user": admin_user.username,
        "active_sessions_count": len(_active_sessions),
        "total_cohort_records": len(df),
        "total_branches": len(df["branch"].unique()) if len(df) else 0,
        "overall_placement_rate": round((len(df[df["placed"] == 1]) / len(df) * 100), 1) if len(df) else 0,
        "models": {
            "ml_classifier": "RandomForestClassifier(n_estimators=120)",
            "gemini_agent": os.getenv("GEMINI_MODEL", "gemini-3.8-flash"),
        },
        "server_time": time.time()
    }
