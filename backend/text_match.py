"""Exact-phrase matching for short chat queries."""

import re

_GREETING_QUERY_PREFIX = (
    r"(?:(?:hi+|hello+|hey+|hai+|hlo+|yo+|namaste)"
    r"(?: ?(?:das|boss|bro|baby|babe|ai|there))?[,!.-]* ?)?"
)


def _matches_exact_query(text: str, pattern: str) -> bool:
    normalized = re.sub(r"\s+", " ", (text or "").strip().lower()).rstrip("!.,? ").strip()
    return re.fullmatch(pattern, normalized) is not None
