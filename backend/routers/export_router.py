"""
APIs & Communication: Export & Report Generation Router
Handles PDF analytics generation, CSV cohort data streaming, and ATS resume PDF export.
"""

import re
import logging
from typing import Optional, Dict, Any
from fastapi import APIRouter, Response, HTTPException, Query, Body, Request

from backend.analytics_engine import filter_cohort_records
from backend.pdf_engine import generate_analytics_pdf
from backend.resume_auditor import generate_resume_audit_pdf
from backend.security import rate_limiter, get_client_ip, get_session_or_client_key

logger = logging.getLogger("pathfinder.export")
export_router = APIRouter(tags=["Exports & Document Generation"])


@export_router.get("/api/export/csv")
def export_csv_endpoint(
    request: Request,
    year: Optional[int] = Query(2026),
    branch: Optional[str] = Query("All"),
    gender: Optional[str] = Query("All"),
    skill: Optional[str] = Query("All")
):
    """Exports filtered cohort placement dataset as a downloadable CSV."""
    client_ip = get_client_ip(request)
    session_key = get_session_or_client_key(request)
    allowed, _ = rate_limiter.check(f"export_csv:{session_key}", max_requests=20, window_seconds=60)
    ip_burst_ok, _ = rate_limiter.check(f"export_csv_burst:{client_ip}", max_requests=200, window_seconds=60)
    if not allowed or not ip_burst_ok:
        raise HTTPException(status_code=429, detail="Too many CSV export requests. Please wait a moment.")
    df = filter_cohort_records(year=year, branch=branch, gender=gender, skill=skill)
    csv_data = df.to_csv(index=False)
    safe_branch = re.sub(r"[^a-zA-Z0-9_\-]", "", str(branch or "All"))[:40] or "All"
    safe_year = "all" if year == 0 else str(year if year is not None else 2026)
    filename = f"pathfinder_cohort_{safe_year}_{safe_branch}.csv"
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )


@export_router.get("/api/export/pdf")
def export_pdf_endpoint(
    request: Request,
    year: Optional[int] = Query(2026),
    branch: Optional[str] = Query("All"),
    gender: Optional[str] = Query("All"),
    skill: Optional[str] = Query("All")
):
    """Generates an executive placement analytics summary PDF."""
    client_ip = get_client_ip(request)
    session_key = get_session_or_client_key(request)
    allowed, _ = rate_limiter.check(f"pdf:{session_key}", max_requests=20, window_seconds=60)
    ip_burst_ok, _ = rate_limiter.check(f"pdf_burst:{client_ip}", max_requests=250, window_seconds=60)
    if not allowed or not ip_burst_ok:
        raise HTTPException(status_code=429, detail="Too many PDF export requests. Please wait 60 seconds.")

    try:
        resolved_year = 2026 if year is None else year
        safe_branch_label = str(branch or "All").strip()[:60] or "All"
        df = filter_cohort_records(year=resolved_year, branch=safe_branch_label, gender=gender or "All", skill=skill or "All")
        filters = {"Year": "All Years" if resolved_year == 0 else resolved_year, "Branch": safe_branch_label}
        pdf_bytes = generate_analytics_pdf(data=df, filters=filters)
        safe_branch_file = re.sub(r"[^a-zA-Z0-9_\-]", "", safe_branch_label)[:40] or "All"
        safe_year_file = "all" if resolved_year == 0 else str(resolved_year)
        filename = f"pathfinder_analytics_{safe_year_file}_{safe_branch_file}.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f"inline; filename={filename}"}
        )
    except Exception as e:
        logger.exception(f"Failed to generate analytics PDF: {e}")
        raise HTTPException(status_code=500, detail="Failed to generate analytics PDF. Please try again.")


@export_router.post("/api/export/resume-pdf")
def export_resume_pdf_endpoint(
    request: Request,
    payload: Dict[str, Any] = Body(...)
):
    """Compiles structured candidate profile into a clean ATS-friendly PDF resume."""
    client_ip = get_client_ip(request)
    session_key = get_session_or_client_key(request, user_hint=str(payload.get("full_name") or ""))
    allowed, _ = rate_limiter.check(f"resume_pdf:{session_key}", max_requests=20, window_seconds=60)
    ip_burst_ok, _ = rate_limiter.check(f"resume_pdf_burst:{client_ip}", max_requests=250, window_seconds=60)
    if not allowed or not ip_burst_ok:
        raise HTTPException(status_code=429, detail="Too many resume PDF compilation requests. Please wait 60 seconds.")

    try:
        pdf_bytes = generate_resume_audit_pdf(payload)
        raw_name = str(payload.get("full_name") or "candidate").strip()
        candidate_name = re.sub(r"[^a-zA-Z0-9_\-]", "", raw_name.replace(" ", "_"))[:40] or "candidate"
        filename = f"{candidate_name}_ATS_Resume.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )
    except Exception as e:
        logger.exception(f"Failed to compile resume: {e}")
        raise HTTPException(status_code=500, detail="Failed to compile resume. Please try again.")
