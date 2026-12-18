"""Single source of the judge / project FAQ injected into every backend DAS system prompt."""

import math
from pathlib import Path

from backend.ml_engine import get_cross_validation_status

JUDGE_FAQ_PATH = Path(__file__).resolve().parents[1] / "prompts" / "judge_faq.txt"
# Measured 5-fold stratified CV accuracy of the 120-tree Random Forest on the 972-record synthetic
# dataset; used until the live benchmark (computed in the background at startup) is ready.
FALLBACK_ML_ACCURACY = "87.8%"


def current_ml_accuracy_label() -> str:
    """Live dataset-level CV accuracy as a percentage label, without ever triggering training."""
    status = get_cross_validation_status()
    accuracy = status.get("accuracy")
    if status.get("status") == "ready" and isinstance(accuracy, (int, float)) and math.isfinite(accuracy):
        return f"{accuracy * 100:.1f}%"
    return FALLBACK_ML_ACCURACY


def build_judge_faq_prompt() -> str:
    """Judge FAQ text with the current accuracy filled in (empty if the file is missing)."""
    try:
        template = JUDGE_FAQ_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    return template.replace("{ml_accuracy}", current_ml_accuracy_label())
