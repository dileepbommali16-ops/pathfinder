"""
Measured model-quality metrics for the readiness Random Forest.

The accuracy figure shown in /api/health is computed here with stratified
k-fold cross-validation on the same features and hyperparameters that
backend.ml_engine uses for predictions. It is never hardcoded.

The computation runs once in a background thread so the Render health check
(/api/health) never waits on model training.
"""

import logging
import threading
from typing import Any, Dict, Optional

logger = logging.getLogger("pathfinder.ml_metrics")

FEATURES = ["cgpa", "backlogs", "internships", "communication_score", "coding_score"]
TARGET = "placed"
N_ESTIMATORS = 120
RANDOM_STATE = 42
DEFAULT_FOLDS = 5

_lock = threading.Lock()
_result: Optional[Dict[str, Any]] = None
_worker: Optional[threading.Thread] = None


def compute_cv_metrics(folds: int = DEFAULT_FOLDS) -> Dict[str, Any]:
    """Run stratified k-fold cross-validation and return a JSON-safe summary."""
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.model_selection import StratifiedKFold, cross_val_score
    from backend.data_service import get_placement_df

    df = get_placement_df().copy()
    df = df.rename(columns={"communicationScore": "communication_score", "codingScore": "coding_score"})
    if "backlogs" not in df.columns:
        df["backlogs"] = 0

    missing = [c for c in FEATURES + [TARGET] if c not in df.columns]
    if df.empty or missing:
        raise ValueError(f"placement data unavailable or missing columns: {missing}")

    data = df[FEATURES + [TARGET]].dropna()
    X = data[FEATURES]
    y = data[TARGET]

    cv = StratifiedKFold(n_splits=folds, shuffle=True, random_state=RANDOM_STATE)
    model = RandomForestClassifier(n_estimators=N_ESTIMATORS, random_state=RANDOM_STATE)
    scores = cross_val_score(model, X, y, cv=cv, scoring="accuracy")

    return {
        "status": "measured",
        "cv_accuracy": round(float(scores.mean()), 4),
        "cv_std": round(float(scores.std()), 4),
        "folds": int(folds),
        "records": int(len(data)),
        "method": f"stratified {folds}-fold cross-validation, RandomForestClassifier(n_estimators={N_ESTIMATORS})",
        "dataset": "synthetic",
    }


def _run_in_background(folds: int) -> None:
    global _result
    try:
        outcome = compute_cv_metrics(folds)
        logger.info("RF cross-validation accuracy measured: %s", outcome.get("cv_accuracy"))
    except Exception as exc:  # never crash the API because of a metrics job
        logger.warning("RF cross-validation failed: %s", exc)
        outcome = {"status": "unavailable", "cv_accuracy": None, "error": type(exc).__name__}
    with _lock:
        _result = outcome


def get_cv_metrics(block: bool = False, folds: int = DEFAULT_FOLDS) -> Dict[str, Any]:
    """
    Return cached CV metrics. When not yet computed, start the background job
    and return a 'pending' status (or wait for it when block=True).
    """
    global _worker
    with _lock:
        if _result is not None:
            return dict(_result)
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_run_in_background, args=(folds,), daemon=True, name="rf-cv-metrics")
            _worker.start()
        worker = _worker

    if block:
        worker.join()
        with _lock:
            if _result is not None:
                return dict(_result)

    return {"status": "pending", "cv_accuracy": None}


def reset_cv_metrics_cache() -> None:
    """Test helper: clear the cached result."""
    global _result, _worker
    with _lock:
        _result = None
        _worker = None
