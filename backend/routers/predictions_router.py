"""Computes placement readiness score via the Random Forest ML Engine + Senior Hiring calibration."""

from typing import Dict, Any, List
from fastapi import APIRouter, HTTPException, Body

from backend.models import PredictionResult
from backend.ml_engine import predict_placement
from backend.data_service import get_skills

predictions_router = APIRouter(tags=["ML Readiness & Predictions"])


@predictions_router.post("/api/predict", response_model=PredictionResult)
def predict_endpoint(payload: Dict[str, Any] = Body(...)):
    """Computes placement readiness score via the Random Forest ML Engine + Senior Hiring calibration."""
    try:
        missing = [k for k in ("cgpa", "coding", "communication", "internships") if payload.get(k) is None]
        if payload.get("backlogs", payload.get("active_backlogs")) is None:
            missing.append("backlogs")
        if missing:
            raise HTTPException(status_code=422, detail=f"Missing required fields: {', '.join(missing)}")

        cgpa = max(0.0, min(10.0, float(payload["cgpa"])))
        coding = max(0.0, min(10.0, float(payload["coding"])))
        communication = max(0.0, min(10.0, float(payload["communication"])))
        internships = max(0.0, min(20.0, float(payload["internships"])))
        backlogs = max(0.0, min(50.0, float(payload.get("backlogs", payload.get("active_backlogs")))))
        projects_count = max(0, min(25, int(payload.get("projects_count", payload.get("projectsCount", 0)) or 0)))
        if cgpa <= 0:
            raise HTTPException(status_code=422, detail="CGPA is required and must be greater than 0.")
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid numeric metrics provided for prediction.")

    raw_skills = payload.get("skills") or payload.get("technicalSkills") or []
    skills = [str(s).strip() for s in raw_skills if str(s).strip()] if isinstance(raw_skills, list) else []
    raw_certs = payload.get("certifications") or []
    certs = [str(c).strip() for c in raw_certs if str(c).strip()] if isinstance(raw_certs, list) else []

    return predict_placement(
        cgpa=cgpa,
        coding=coding,
        communication=communication,
        internships=internships,
        backlogs=backlogs,
        projects_count=projects_count,
        skills=skills,
        certifications=certs,
        github_url=str(payload.get("github_url", payload.get("githubUrl", "")) or ""),
        leetcode_url=str(payload.get("leetcode_url", payload.get("leetcodeUrl", "")) or ""),
        target_role=str(payload.get("target_role", payload.get("targetRole", "Software Development Engineer (SDE)")) or "Software Development Engineer (SDE)"),
        ats_score=payload.get("ats_score"),
        github_verified_score=payload.get("github_verified_score"),
        tenth_percentage=payload.get("tenth_percentage"),
        twelfth_percentage=payload.get("twelfth_percentage"),
    )


@predictions_router.post("/api/skill-gap")
def skill_gap_endpoint(payload: Dict[str, Any] = Body(...)):
    """Identifies calibrated candidate strengths, hiring blockers, and role skill deficits."""
    raw_skills = payload.get("skills") or payload.get("technicalSkills") or []
    user_skills = set(str(s).strip().lower() for s in raw_skills if str(s).strip())
    target_role = str(payload.get("target_role", payload.get("targetRole", "Software Development Engineer (SDE)")) or "Software Development Engineer (SDE)")

    pred = predict_endpoint(payload)

    industry_skills = get_skills()
    gaps: List[Dict[str, Any]] = []

    for item in industry_skills:
        skill_name = (item.get("name") or item.get("skill") or "").strip()
        if not skill_name:
            continue
        if skill_name.lower() not in user_skills:
            gaps.append({
                "skill": skill_name,
                "importance": item.get("priority") or item.get("importance", "High"),
                "placement_rate": item.get("placementRateWithSkill") or item.get("placement_rate", 85.0),
                "recommendation": item.get("actionableStep") or f"Add verifiable {skill_name} evidence in a deployed repo.",
            })

    return {
        "target_role": target_role,
        "total_gaps": len(gaps),
        "gap_analysis": gaps[:6],
        "strengths": pred.strengths,
        "priorities": pred.priorities,
        "category_breakdown": pred.breakdown,
    }
