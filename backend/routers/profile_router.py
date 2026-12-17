"""
APIs & Databases: Student Profile & Readiness History Router
Handles candidate profile CRUD, strict 403 ownership checks, readiness audits,
and historical snapshots using the database repository layer with async background recording.
"""

from typing import Optional, Dict
from fastapi import APIRouter, HTTPException, Query, Depends

from backend.models import StudentProfile, ReadinessAuditResult, UserSession
from backend.repositories.user_repository import UserRepository
from backend.routers.auth_router import get_current_user
from backend.data_service import compute_cohort_benchmark
from backend.ml_engine import predict_placement
from backend.database import (
    get_user_profile_by_id,
    get_user_profile_by_email,
    save_user_profile,
)
from backend.logging_config import logger

profile_router = APIRouter(tags=["Student Profile & Readiness"])

# In-memory fast cache
_user_profiles: Dict[str, StudentProfile] = {}


@profile_router.get("/api/profile", response_model=StudentProfile)
def get_profile(
    user_id: Optional[str] = Query(None, description="Explicit user_id to look up"),
    username: Optional[str] = Query(None),
    email: Optional[str] = Query(None),
    user: UserSession = Depends(get_current_user)
):
    """
    Authorization & Ownership Check:
    Every API route reading a student profile verifies that the logged-in user owns that profile.
    Changing the user_id in the request to another user's ID returns 403 Forbidden.
    """
    # 1. Authorization Ownership Check
    if user_id and user_id != user.user_id:
        logger.warning(
            f"[AUTHORIZATION 403] User '{user.user_id}' attempted to access profile of '{user_id}'"
        )
        raise HTTPException(
            status_code=403,
            detail=f"Forbidden: You are not authorized to view user '{user_id}' profile."
        )

    if user.is_authenticated and email and email.strip().lower() != (user.email or "").strip().lower():
        logger.warning(
            f"[AUTHORIZATION 403] User '{user.user_id}' attempted to access profile by email '{email}'"
        )
        raise HTTPException(
            status_code=403,
            detail="Forbidden: You are not authorized to view another user's profile."
        )

    # Unauthenticated callers must never read persisted user profiles (prevents email/username PII IDOR)
    if not user.is_authenticated:
        return StudentProfile(
            user_id=user.user_id,
            email=email or user.email,
            full_name=user.username if user.username != "Student Candidate" else "Student Candidate",
            onboarding_completed=False,
            wizard_step=1,
        )

    # 2. Determine target lookup key (strictly scoped to authenticated user)
    target_key = user.user_id

    # Look up in persistent SQL database first
    if target_key and target_key != "usr_anonymous":
        db_profile = get_user_profile_by_id(target_key)
        if db_profile:
            return StudentProfile(**db_profile)

    # Email fallback only for verified identities (Google/GitHub). Password-less logins can't
    # prove they own an email, so they only ever see the profile stored under their own id.
    if user.auth_provider in ("google", "github"):
        verified_email = (user.email or "").strip().lower()
        if verified_email and verified_email != "candidate@pathfinder.ai":
            db_profile = get_user_profile_by_email(verified_email)
            if db_profile:
                return StudentProfile(**db_profile)

    # In-memory session fallback
    if target_key and target_key in _user_profiles:
        return _user_profiles[target_key]

    # Return clean initial profile with onboarding_completed = False so the onboarding wizard triggers
    return StudentProfile(
        user_id=user.user_id,
        email=user.email,
        full_name=user.username if user.username != "Student Candidate" else "Student Candidate",
        onboarding_completed=False,
        wizard_step=1
    )


@profile_router.get("/api/profile/{target_user_id}", response_model=StudentProfile)
def get_profile_by_user_id_endpoint(
    target_user_id: str,
    user: UserSession = Depends(get_current_user)
):
    """
    Targeted Profile Access with strict 403 Ownership Enforcement:
    Verifies that the caller owns the requested profile.
    """
    if not user.is_authenticated:
        logger.warning(f"[AUTHORIZATION 403] Unauthenticated request to /api/profile/{target_user_id}")
        raise HTTPException(status_code=403, detail="Forbidden: Authentication required.")

    if user.user_id != target_user_id:
        logger.warning(f"[AUTHORIZATION 403] User '{user.user_id}' attempted to access profile of '{target_user_id}'")
        raise HTTPException(
            status_code=403,
            detail=f"Forbidden: You are not authorized to view user '{target_user_id}' profile."
        )

    db_profile = get_user_profile_by_id(target_user_id)
    if not db_profile:
        raise HTTPException(status_code=404, detail="Student profile not found.")
    return StudentProfile(**db_profile)


@profile_router.post("/api/profile", response_model=StudentProfile)
def update_profile(profile: StudentProfile, user: UserSession = Depends(get_current_user)):
    """
    Authorization & Ownership Check:
    Every API route writing a student profile verifies that the logged-in user owns that profile.
    Changing the user_id in the request to another user's ID returns 403 Forbidden.
    Persists profile to the persistent SQL database.
    """
    # 1. Authorization Ownership Check
    if profile.user_id and profile.user_id != user.user_id and profile.user_id != "usr_anonymous":
        logger.warning(
            f"[AUTHORIZATION 403] User '{user.user_id}' attempted to overwrite profile of '{profile.user_id}'"
        )
        raise HTTPException(
            status_code=403,
            detail=f"Forbidden: You cannot modify profile belonging to user '{profile.user_id}'."
        )
    elif not user.is_authenticated and profile.user_id and profile.user_id != "usr_anonymous":
        raise HTTPException(
            status_code=403,
            detail="Forbidden: Authentication required to modify user profiles."
        )

    # 2. Server-side calculations & normalization
    multiplier = profile.cgpa_formula_multiplier or 9.5
    profile.backlogs = profile.active_backlogs
    profile.percentage = round(profile.cgpa * multiplier, 1)

    # Logged-out visitors get the computed profile back but nothing is stored: otherwise anyone
    # could write a profile under someone else's email, and all guests would share one row.
    if not user.is_authenticated:
        profile.user_id = "usr_anonymous"
        return profile

    target_key = user.user_id
    profile.user_id = target_key

    # 3. Persist to SQL Database
    save_user_profile(target_key, profile.model_dump())

    # Keep memory cache keyed strictly by the session's own user_id
    _user_profiles[target_key] = profile

    return profile


@profile_router.delete("/api/profile")
def delete_profile(
    user_id: Optional[str] = Query(None),
    email: Optional[str] = Query(None),
    user: UserSession = Depends(get_current_user)
):
    """Deletes profile with strict authentication and ownership protection."""
    if not user.is_authenticated:
        raise HTTPException(status_code=401, detail="Authentication required to delete a profile.")

    if user_id and user_id != user.user_id:
        raise HTTPException(status_code=403, detail="Forbidden: You cannot delete another user's profile.")

    if email and email.strip().lower() != user.email.strip().lower():
        raise HTTPException(status_code=403, detail="Forbidden: You cannot delete another user's profile.")

    target = user.user_id
    deleted = UserRepository.delete(target)
    if target in _user_profiles:
        del _user_profiles[target]
    return {"status": "deleted" if deleted else "not_found", "target": target}


@profile_router.post("/api/profile/calculate", response_model=ReadinessAuditResult)
def calculate_readiness_audit(profile: StudentProfile):
    """Computes placement readiness score, strengths, gaps, and benchmarks."""
    if profile.cgpa <= 0:
        raise HTTPException(status_code=422, detail="CGPA is required to compute readiness.")
    if not (profile.branch or "").strip():
        raise HTTPException(status_code=422, detail="Branch is required to compute the cohort benchmark.")

    pred = predict_placement(profile)

    benchmark = compute_cohort_benchmark(
        branch=profile.branch.strip(),
        cgpa=profile.cgpa
    )

    strengths = list(pred.strengths)
    gaps = list(pred.priorities)

    return ReadinessAuditResult(
        chance=pred.chance,
        label=pred.label,
        tone=pred.tone,
        overall_percentage=profile.percentage or (profile.cgpa * 9.5),
        cgpa=profile.cgpa,
        conversion_formula="CGPA * 9.5",
        strengths=strengths,
        gaps=gaps,
        recommended_skills=["System Design", "Cloud Architecture", "LeetCode Mediums"],
        breakdown=pred.breakdown,
        cohort_comparison=benchmark,
        next_steps=[
            "Complete 2 LeetCode Medium problems daily focusing on sliding windows and trees.",
            "Deploy your full-stack project live on Vercel/Render with Docker containerization.",
            "Schedule a behavioral STAR method mock interview with Pathfinder AI Coach.",
        ],
        is_estimated=pred.is_estimated,
        data_source=pred.data_source
    )