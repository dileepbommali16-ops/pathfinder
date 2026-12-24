"""
APIs & Communication / Reliability: Health & System Diagnostics Router
Exposes standard system health, Kubernetes/Render liveness and readiness probes,
cache metrics, and external AI service diagnostics.
"""

import logging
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
from backend.ml_engine import get_cross_validation_status, get_trained_model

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
    try:
        rf_model, rf_features = get_trained_model()
        estimators_count = int(getattr(rf_model, "n_estimators", 120))
        features_count = int(getattr(rf_model, "n_features_in_", len(rf_features or [])))
    except Exception:
        ml_status = "initializing"

    benchmark = get_cross_validation_status()
    baseline_accuracy = benchmark.get("accuracy")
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
            # Compatibility aliases are explicitly scoped to the dataset-level baseline.
            "accuracy": baseline_accuracy,
            "accuracy_percent": round(baseline_accuracy * 100, 1) if baseline_accuracy is not None else None,
            "accuracy_scope": "dataset_level_random_forest_baseline_only_not_individual_readiness_or_hybrid_pipeline",
            "benchmark_status": benchmark.get("status", "pending"),
            "benchmark_error": benchmark.get("error"),
            "baseline_accuracy": baseline_accuracy,
            "baseline_accuracy_percent": round(baseline_accuracy * 100, 1) if baseline_accuracy is not None else None,
            "validation_method": "5_fold_stratified_cross_validation",
            "dataset_type": f"{dataset_records}_record_synthetic_placement_dataset" if dataset_ok else "synthetic_placement_dataset",
            "features_count": features_count,
            "scoring_mode": "serving_random_forest_probability_blended_with_evidence_rubric_and_eligibility_caps",
        },
        "cache": cache.stats(),
        "security": "CORS, Rate-Limiting, Signed Session Auth, Input Sanitization"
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
    except Exception as e:
        errors.append(f"Database error: {str(e)}")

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

    # 1. Fetch available models from API
    available_models = []
    try:
        req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key}
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            for m in data.get("models", []):
                name = m.get("name", "").replace("models/", "")
                methods = m.get("supportedGenerationMethods", [])
                if "generateContent" in methods:
                    available_models.append(name)
    except Exception as e:
        return {"status": "list_models_failed", "error": str(e)}

    # 2. Test candidate models
    results = {}
    working_models = []
    candidates_to_test = [m for m in available_models if "flash" in m.lower() or "gemini" in m.lower()][:10]

    for m in candidates_to_test:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent"
        payload = json.dumps({"contents": [{"parts": [{"text": "Hi"}]}]}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=6) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                results[m] = {"status": "ok", "code": resp.status}
                working_models.append(m)
        except urllib.error.HTTPError as he:
            b = ""
            try:
                b = he.read().decode("utf-8", errors="replace")
            except Exception:
                logging.getLogger(__name__).debug("Ignored non-fatal error", exc_info=True)
            results[m] = {"status": "http_error", "code": he.code, "reason": he.reason, "body": b[:300]}
        except Exception as e:
            results[m] = {"status": "error", "message": str(e)}

    return {
        "configured": True,
        "available_models_count": len(available_models),
        "available_models": available_models,
        "tested": results,
        "working_models": working_models
    }

