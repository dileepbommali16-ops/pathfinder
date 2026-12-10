import time
import re
import html
import hashlib
import hmac
import logging
import threading
from typing import Dict, Optional, Tuple, Any
from collections import defaultdict
from fastapi import Request, HTTPException, status, Header

# ==========================================
# 1. RATE LIMITING & ABUSE PREVENTION
# ==========================================

class SlidingWindowRateLimiter:
    """In-memory thread-safe sliding window rate limiter safe under 50+ concurrent requests."""
    def __init__(self):
        self.requests: Dict[str, list[float]] = defaultdict(list)
        self._lock = threading.Lock()

    def check(self, key: str, max_requests: int, window_seconds: int = 60) -> Tuple[bool, int]:
        now = time.time()
        window_start = now - window_seconds
        with self._lock:
            timestamps = self.requests.get(key, [])
            active = [timestamp for timestamp in timestamps if timestamp > window_start]

            if len(active) >= max_requests:
                self.requests[key] = active
                return False, 0

            active.append(now)
            self.requests[key] = active
            remaining = max_requests - len(active)

            if len(self.requests) > 4000:
                stale_keys = [
                    candidate for candidate, values in self.requests.items()
                    if not values or values[-1] <= window_start
                ]
                for stale_key in stale_keys[:1000]:
                    self.requests.pop(stale_key, None)

            return True, remaining


rate_limiter = SlidingWindowRateLimiter()

# ==========================================
# 2. AI BUDGET & USER USAGE CAPS
# ==========================================

class AIUsageBudgetManager:
    """Thread-safe AI budget guard; defaults to 200 requests per session/client per day."""
    def __init__(self, daily_limit: int = 200):
        self.daily_limit = daily_limit
        self._lock = threading.Lock()
        self.usage: Dict[str, Dict[str, int]] = defaultdict(lambda: {"day": 0, "count": 0})

    def consume(self, user_key: str) -> Tuple[bool, int, int]:
        current_day = int(time.time() // 86400)
        with self._lock:
            entry = self.usage[user_key]

            if entry["day"] != current_day:
                entry["day"] = current_day
                entry["count"] = 0

            if entry["count"] >= self.daily_limit:
                return False, entry["count"], self.daily_limit

            entry["count"] += 1

            if len(self.usage) > 4000:
                old_keys = [key for key, value in self.usage.items() if value.get("day") != current_day]
                for old_key in old_keys[:1000]:
                    self.usage.pop(old_key, None)

            return True, entry["count"], self.daily_limit


ai_budget_manager = AIUsageBudgetManager()

# ==========================================
# 3. CLIENT IDENTIFICATION HELPER
# ==========================================

def get_client_ip(request: Request) -> str:
    """Extract real client IP securely prioritizing authentic proxy headers."""
    cf_ip = request.headers.get("cf-connecting-ip")
    if cf_ip and cf_ip.strip():
        return cf_ip.strip()

    render_ip = request.headers.get("render-client-ip")
    if render_ip and render_ip.strip():
        return render_ip.strip()

    real_ip = request.headers.get("x-real-ip")
    if real_ip and real_ip.strip():
        return real_ip.strip()

    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        parts = [part.strip() for part in forwarded.split(",") if part.strip()]
        if len(parts) > 1:
            return parts[-1]
        if parts:
            return parts[0]

    return request.client.host if request.client else "0.0.0.0"


def get_session_or_client_key(request: Request, user_hint: str = "") -> str:
    """Return an isolated rate-limit key for a session, user, token, or client."""
    sid = (request.headers.get("x-session-id") or "").strip()
    if sid and re.match(r"^[A-Za-z0-9_.:-]{4,80}$", sid):
        return f"sess:{sid}"

    auth = (request.headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        token = auth.split(" ", 1)[-1].strip()
        if token:
            token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()[:16]
            return f"tok:{token_hash}"

    clean_hint = (user_hint or "").strip().lower()
    if clean_hint:
        hint_hash = hashlib.sha256(clean_hint.encode("utf-8")).hexdigest()[:16]
        return f"usr:{hint_hash}"

    return f"ip:{get_client_ip(request)}"

# ==========================================
# 4. INPUT SANITIZATION & XSS PREVENTION
# ==========================================

DANGEROUS_PATTERNS = [
    re.compile(r"<script[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL),
    re.compile(r"javascript:\s*", re.IGNORECASE),
    re.compile(r"on\w+\s*=", re.IGNORECASE),
    re.compile(r"<iframe[^>]*>.*?</iframe>", re.IGNORECASE | re.DOTALL),
]


def sanitize_user_input(text: Optional[str], max_length: int = 4000) -> str:
    """Sanitize text by stripping dangerous script constructs and enforcing length."""
    if not text:
        return ""
    cleaned = text[:max_length]
    for pattern in DANGEROUS_PATTERNS:
        cleaned = pattern.sub("", cleaned)
    return cleaned.strip()

# ==========================================
# 5. SECURE FILE UPLOAD VALIDATION
# ==========================================

MAX_RESUME_FILE_SIZE = 50 * 1024 * 1024  # 50 MB
PDF_MAGIC_BYTES = b"%PDF-"
ZIP_MAGIC_BYTES = b"PK\x03\x04"


def validate_resume_upload(filename: str, content: bytes):
    """Validate resume uploads: maximum 50 MB, supported extension, and authentic file signature."""
    if len(content) > MAX_RESUME_FILE_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds maximum allowed size of {MAX_RESUME_FILE_SIZE // (1024 * 1024)}MB"
        )

    lower_name = filename.lower()
    if lower_name.endswith(".pdf"):
        if not content.startswith(PDF_MAGIC_BYTES):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="File content failed PDF magic signature verification."
            )
    elif lower_name.endswith(".docx"):
        if not content.startswith(ZIP_MAGIC_BYTES):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="File content failed DOCX document archive verification."
            )
    elif lower_name.endswith(".txt"):
        try:
            content[:4096].decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="File content is not valid UTF-8 text."
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid file format. Please upload a PDF (.pdf), Word document (.docx), or plain text resume (.txt)."
        )


validate_pdf_upload = validate_resume_upload

# ==========================================
# 6. ROLE-BASED ACCESS CONTROL (RBAC)
# ==========================================

def require_role(allowed_roles: list[str]):
    """Create a FastAPI dependency that enforces role-based permissions."""
    def role_checker(request: Request):
        auth_header = request.headers.get("Authorization") or request.headers.get("authorization")
        from backend.oauth import _active_sessions, verify_signed_session_token
        token = None
        if auth_header and auth_header.startswith("Bearer "):
            token = auth_header.split("Bearer ", 1)[-1].strip()

        user = None
        if token and token in _active_sessions:
            user = _active_sessions[token]
        elif token:
            user = verify_signed_session_token(token)

        if not user or not user.is_authenticated:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required to perform this action."
            )

        if user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Forbidden: Action requires role in {allowed_roles}, but current role is '{user.role}'."
            )
        return user

    return role_checker

# ==========================================
# 7. OWASP SECURITY HEADERS CONFIGURATION
# ==========================================

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "X-XSS-Protection": "1; mode=block",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
    "Content-Security-Policy": (
        "default-src 'self' https: data: blob: 'unsafe-inline' 'unsafe-eval'; "
        "img-src 'self' https: data: blob:; "
        "connect-src 'self' https: wss:; "
        "frame-ancestors 'self'; "
        "upgrade-insecure-requests;"
    )
}

# ==========================================
# 8. WEBHOOK SIGNATURE VERIFICATION
# ==========================================

def verify_webhook_signature(
    payload_bytes: bytes,
    signature_header: Optional[str],
    secret: str,
    header_prefix: str = "sha256="
) -> bool:
    """Verify an incoming webhook payload against an HMAC SHA-256 signature."""
    if not signature_header or not secret:
        return False

    signature = signature_header.strip()
    if header_prefix and signature.startswith(header_prefix):
        signature = signature[len(header_prefix):]

    expected_hash = hmac.new(
        secret.encode("utf-8"),
        payload_bytes,
        hashlib.sha256
    ).hexdigest()

    return hmac.compare_digest(signature.lower(), expected_hash.lower())

# ==========================================
# 9. BOT PROTECTION & HONEYPOT
# ==========================================

def check_bot_protection(honeypot_value: Optional[str] = None) -> bool:
    """Return false when an automated client populates the hidden honeypot field."""
    return not (honeypot_value and honeypot_value.strip())

# ==========================================
# 10. ADMIN ACTION AUDIT LOGGING
# ==========================================

audit_logger = logging.getLogger("pathfinder.audit")


def log_admin_action(admin_identifier: str, action: str, target: str = "", details: Dict[str, Any] = None):
    """Record an audit-trail entry for an administrative action."""
    audit_logger.info(
        f"[AUDIT_LOG] Administrator='{admin_identifier}' Action='{action}' Target='{target}' Details={details or {}}"
    )
