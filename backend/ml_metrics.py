"""Measured validation metrics for Pathfinder's placement model."""

from functools import lru_cache
from typing import Any, Dict, List

import pandas as pd
from sklearn.base import clone
from sklearn.model_selection import StratifiedKFold, cross_val_score

from backend.data_service import get_placement_df

DEFAULT_FEATURES = [
    "cgpa",
    "backlogs",
    "internships",
    "communication_score",
    "coding_score",
]


@lru_cache(maxsize=1)
def get_ml_validation_metrics(model: Any, features: tuple[str, ...] = tuple(DEFAULT_FEATURES)) -> Dict[str, Any]:
    """Return reproducible 5-fold stratified CV metrics for the current cohort.

    A cloned estimator is evaluated so the cached production model is never mutated.
    Failures are reported honestly instead of returning a fabricated score.
    """
    try:
        frame = get_placement_df().copy().rename(
            columns={
                "communicationScore": "communication_score",
                "codingScore": "coding_score",
            }
        )
        if "backlogs" not in frame.columns:
            frame["backlogs"] = 0

        feature_list: List[str] = list(features)
        required = feature_list + ["placed"]
        missing = [column for column in required if column not in frame.columns]
        if missing:
            raise ValueError(f"Missing validation columns: {', '.join(missing)}")

        validation = frame[required].dropna()
        if validation.empty or validation["placed"].nunique() < 2:
            raise ValueError("Validation dataset must contain at least two target classes")

        splitter = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
        scores = cross_val_score(
            clone(model),
            validation[feature_list],
            validation["placed"],
            cv=splitter,
            scoring="accuracy",
            n_jobs=1,
        )
        return {
            "status": "measured",
            "method": "5_fold_stratified_cross_validation",
            "accuracy": round(float(scores.mean()), 4),
            "std_dev": round(float(scores.std()), 4),
            "fold_scores": [round(float(score), 4) for score in scores],
            "records_evaluated": int(len(validation)),
        }
    except Exception as exc:
        return {
            "status": "unavailable",
            "method": "5_fold_stratified_cross_validation",
            "accuracy": None,
            "std_dev": None,
            "fold_scores": [],
            "records_evaluated": 0,
            "error": str(exc),
        }
