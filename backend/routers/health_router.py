"""
APIs & Communication / Reliability: Health & System Diagnostics Router
Exposes standard system health, Kubernetes/Render liveness and readiness probes,
cache metrics, and external AI service diagnostics.
"""

import os
import time
import subprocess
from fastapi import APIRouter, status, Depends
from fastapi.responses import JSONResponse

from backend.config import get_settings
from backend.routers.auth_router import require_admin
from backend.cache import cache
from backend.reliability import gemini_circuit_breaker
from backend.database import DB_PATH, get_db_connection
from backend.supabase_store import is_cloud_db_configured
from backend.data_service import get_placement_df
from backend.config.key_resolver import get_gemini_key_candidates
from backend.gemini_engine import get_last_gemini_diagnostic
from backend.ml_engine import get_trained_model
from backend.ml_metrics import get_ml_validation_metrics

health_router = APIRouter(tags=["Health & System Diagnostics"])

_START_TIME = time.time()
_GIT_SHA = os.getenv("RENDER_GIT_COMMIT") or os.getenv("VERCEL_GIT_COMMIT_SHA") or ""
if not _GIT_SHA:
    try:
        _GIT_SHA = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL
        ).decode().strip()
    except Exception:
        _GIT_SHA = "prod"


@health_router.api_route("/", methods=["GET", "HEAD"])
@health_router.api_route("/health", methods=["GET", "HEAD"])
@health_router.api_route("/api/health", methods=["GET", "HEAD"])
def full_health_check():
    """Authoritative platform health check endpoint reporting all operational sub-systems."""
    settings = get_settings()
    df = get_placement_df()
    dataset_records = len(df)
    dataset_ok = dataset_records > 0

    gemini_key = settings.gemini_api_key or ""
    key_candidates = get_gemini_key_candidates()
    gemini_configured = bool((gemini_key and len(gemini_key) > 5) or key_candidates)

    sqlite_ok = DB_PATH.exists()
    cloud_db_ok = is_cloud_db_configured()

    ml_status = "ready"
    estimators_count = 120
    features_count = 0
    ml_validation = {
        "status": "unavailable",
        "method": "5_fold_stratified_cross_validation",
        "accuracy": None,
    }
    try:
        rf_model, rf_features = get_trained_model()
        estimators_count = int(getattr(rf_model, "n_estimators", 120))
        features_count = int(getattr(rf_model, "n_features_in_", len(rf_features or [])))
        ml_validation = get_ml_validation_metrics(rf_model, tuple(rf_features or []))
    except Exception as exc:
        ml_status = "initializing"
        ml_validation = {
            "status": "unavailable",
            "method": "5_fold_stratified_cross_validation",
            "accuracy": None,
            "error": str(exc),
        }

    return {
        "status": "online" if dataset_ok else "degraded",
        "agent": "DAS 3D Live Agent",
        "service": "Pathfinder 2.0 Intelligence Engine",
        "version": "2.0.0",
        "git_sha": _GIT_SHA,
        "server": {
            "status": "healthy",
            "uptime_seconds": round(time.time() - _START_TIME, 1),
            "port": settings.port,
            "host": settings.host,
            "environment": settings.environment
        },
        "database_sql": {
            "status": "ready" if sqlite_ok else "initializing",
            "engine": "sqlite_wal",
            "connected": sqlite_ok
        },
        "database_cloud": {
            "status": "connected" if cloud_db_ok else "standalone_mode",
            "engine": "supabase_postgres_pgvector",
            "configured": cloud_db_ok,
            "pgvector_rag": cloud_db_ok
        },
        "dataset": {
            "status": "ready" if dataset_ok else "missing",
            "total_records": dataset_records,
            "branches_count": len(df["branch"].unique()) if dataset_ok else 0,
            "years_covered": sorted(df["year"].unique().tolist()) if dataset_ok else []
        },
        "gemini": {
            "status": "ready" if gemini_configured else "fallback_active",
            "configured": gemini_configured,
            "keys_configured": len(key_candidates),
            "model": settings.gemini_model,
            "circuit_breaker": gemini_circuit_breaker.get_status(),
            "diagnostic": get_last_gemini_diagnostic()
        },
        "ml_service": {
            "status": ml_status,
            "model": f"RandomForestClassifier(n_estimators={estimators_count})",
            "accuracy": ml_validation.get("accuracy"),
            "validation": ml_validation,
            "features_count": features_count,
            "scoring_mode": "hybrid_rf_and_evidence_rubric",
        },
        "cache": cache.stats(),
        "security": "Enforced: TLS/CORS, Rate-Limiting, Per-User Isolation, Input Sanitization"
    }


@health_router.get("/api/health/live")
def liveness_probe():
    """Fast, lightweight liveness probe for container orchestrators."""
    return {"status": "alive", "timestamp": time.time()}


@health_router.get("/api/health/ready")
def readiness_probe():
    """Deep readiness probe verifying DB accessibility and core datasets."""
    errors = []
    try:
        with get_db_connection() as conn:
            conn.execute("SELECT 1;").fetchone()
    except Exception as exc:
        errors.append(f"Database error: {str(exc)}")

    df = get_placement_df()
    if len(df) == 0:
        errors.append("Dataset not loaded")

    if errors:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"status": "not_ready", "errors": errors}
        )

    return {"status": "ready", "checks": {"database": "ok", "dataset": f"{len(df)} rows"}}


@health_router.get("/api/cache/stats")
def cache_stats_endpoint():
    """Returns in-memory cache hit rate, capacity, and size metrics."""
    return cache.stats()


@health_router.get("/api/gemini/ping")
def gemini_ping(admin_user=Depends(require_admin)):
    """Admin-only diagnostic ping testing connectivity to Google Gemini API and finding working models."""
    import urllib.request
    import urllib.error
    import json

    from backend.config.key_resolver import get_active_gemini_key
    api_key = get_active_gemini_key()
    if not api_key:
        return {"status": "no_key", "message": "GEMINI_API_KEY is not set"}

    available_models = []
    try:
        req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key}
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            for model in data.get("models", []):
                name = model.get("name", "").replace("models/", "")
                methods = model.get("supportedGenerationMethods", [])
                if "generateContent" in methods:
                    available_models.append(name)
    except Exception as exc:
        return {"status": "list_models_failed", "error": str(exc)}

    results = {}
    working_models = []
    candidates_to_test = [
        model for model in available_models
        if "flash" in model.lower() or "gemini" in model.lower()
    ][:10]

    for model in candidates_to_test:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        payload = json.dumps({"contents": [{"parts": [{"text": "Hi"}]}]}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=6) as resp:
                json.loads(resp.read().decode("utf-8"))
                results[model] = {"status": "ok", "code": resp.status}
                working_models.append(model)
        except urllib.error.HTTPError as http_error:
            body = ""
            try:
                body = http_error.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            results[model] = {
                "status": "http_error",
                "code": http_error.code,
                "reason": http_error.reason,
                "body": body[:300],
            }
        except Exception as exc:
            results[model] = {"status": "error", "message": str(exc)}

    return {
        "configured": True,
        "available_models_count": len(available_models),
        "available_models": available_models,
        "tested": results,
        "working_models": working_models
    }
