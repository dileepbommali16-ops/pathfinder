"""Cached validation metrics for Pathfinder's placement Random Forest."""

import threading
from typing import Any, Dict, Optional

from backend.data_service import get_placement_df

_FEATURES = [
    "cgpa",
    "backlogs",
    "internships",
    "communication_score",
    "coding_score",
]
_METRIC_LOCK = threading.Lock()
_CACHED_METRICS: Optional[Dict[str, Any]] = None


def get_random_forest_validation_metrics() -> Dict[str, Any]:
    """Return cached 5-fold stratified CV metrics, or an explicit unavailable result."""
    global _CACHED_METRICS
    if _CACHED_METRICS is not None:
        return dict(_CACHED_METRICS)

    with _METRIC_LOCK:
        if _CACHED_METRICS is not None:
            return dict(_CACHED_METRICS)

        result: Dict[str, Any] = {
            "accuracy": None,
            "accuracy_percent": None,
            "validation_method": "5_fold_stratified_cross_validation",
            "dataset_type": "synthetic_placement_dataset",
            "dataset_records": 0,
            "folds": 5,
            "status": "unavailable",
        }

        try:
            from sklearn.ensemble import RandomForestClassifier
            from sklearn.model_selection import StratifiedKFold, cross_val_score

            df = get_placement_df().copy()
            training = df.rename(
                columns={
                    "communicationScore": "communication_score",
                    "codingScore": "coding_score",
                }
            )
            if "backlogs" not in training.columns:
                training["backlogs"] = 0

            required_columns = [*_FEATURES, "placed"]
            missing = [column for column in required_columns if column not in training.columns]
            if missing:
                raise ValueError(f"Missing validation columns: {', '.join(missing)}")

            validation_data = training[required_columns].dropna()
            result["dataset_records"] = int(len(validation_data))
            if len(validation_data) < 5:
                raise ValueError("At least 5 complete records are required for validation")
            if validation_data["placed"].nunique() < 2:
                raise ValueError("Validation requires both placement outcome classes")

            model = RandomForestClassifier(n_estimators=120, random_state=42)
            splitter = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
            scores = cross_val_score(
                model,
                validation_data[_FEATURES],
                validation_data["placed"],
                cv=splitter,
                scoring="accuracy",
            )
            accuracy = round(float(scores.mean()), 4)
            result.update(
                {
                    "accuracy": accuracy,
                    "accuracy_percent": round(accuracy * 100, 2),
                    "fold_scores": [round(float(score), 4) for score in scores],
                    "status": "validated",
                }
            )
        except Exception as exc:
            result["error"] = str(exc)[:240]

        _CACHED_METRICS = result
        return dict(_CACHED_METRICS)
