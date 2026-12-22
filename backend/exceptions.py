"""
Backend Fundamentals: Application Exceptions & Uniform Response Envelopes
Defines custom domain exceptions, standard HTTP error responses, and
consistent API envelope wrappers for resilient communication.
"""

from datetime import datetime, timezone
from typing import Any, Optional
from fastapi import Request, status
from fastapi.responses import JSONResponse

from backend.logging_config import get_current_request_id, logger



# ============================================================================
# Domain Exception Hierarchy
# ============================================================================

class PathfinderException(Exception):
    """Base exception for all Pathfinder application errors."""
    def __init__(self, message: str, status_code: int = status.HTTP_500_INTERNAL_SERVER_ERROR, code: str = "INTERNAL_ERROR", details: Optional[Any] = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.details = details


# ============================================================================
# Exception Handlers
# ============================================================================

async def pathfinder_exception_handler(request: Request, exc: PathfinderException) -> JSONResponse:
    """Handles all domain-specific application exceptions."""
    req_id = get_current_request_id()
    logger.warning(f"Domain exception [{exc.code}] on {request.method} {request.url.path}: {exc.message}")
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "success": False,
            "error": {
                "code": exc.code,
                "message": exc.message,
                "details": exc.details,
            },
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "request_id": req_id,
        }
    )
