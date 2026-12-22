"""
Owner profile for the DAS AI voice agent.

PRIVACY RULE: This file's contents must ONLY be included in the context sent to
Gemini when the verified owner (Dileep) is the one logged in and asking — never
for any other user. The backend code that builds the AI's context must check the
logged-in user against OWNER_EMAILS (set in .env) before including this data.

For any other user, only OWNER_PUBLIC_BIO below may be shared.
"""

import os
from typing import Any, Optional

OWNER_PROFILE = {
    "full_name": "Dileep Bommali",
    "preferred_name": "Dileep Das",
    "education": {
        "degree": "B.Tech 3rd year",
        "branch": "CSE (Data Science)",
        "college": "DR RVR NRI DEEMED TO BE UNIVERSITY",
        "location": "Pothavarappadu, Agiripalli",
    },
    "favorite_lecturers": {
        "Dr. Chaitanya madam": "Teaches Machine Learning. Dileep considers her an "
            "all-rounder with many talents, and someone who explains ML concepts "
            "really well.",
        "Swami sir": "Teaches Operating Systems. Dileep considers him an excellent "
            "teacher who explains OS concepts clearly.",
    },
    # Public-safe bio grounded in academic and Pathfinder project facts only.
    "natural_bio": (
        "Dileep Bommali — goes by Dileep Das — is a B.Tech 3rd year student in CSE "
        "with a specialization in Data Science at DR RVR NRI DEEMED TO BE UNIVERSITY, "
        "located at Pothavarappadu, Agiripalli. He built Pathfinder himself as a student "
        "passionate about using AI to help students evaluate their placement readiness "
        "and act on clear, structured roadmaps."
    ),
}

# Safe to share with ANY user, including visitors/stakeholders — no private details.
OWNER_PUBLIC_BIO = (
    "Dileep Bommali is the creator of Pathfinder, a B.Tech CSE (Data Science) "
    "student at DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli, "
    "passionate about building AI-powered tools for student placement "
    "readiness."
)

_VERIFIED_OAUTH_PROVIDERS = frozenset({"google", "github"})


def get_owner_emails() -> set[str]:
    """
    Return explicitly configured owner email addresses from environment only.
    Comma-separated OWNER_EMAILS plus legacy OWNER_EMAIL. Returns empty set if unset.
    """
    raw = ",".join([os.getenv("OWNER_EMAILS", ""), os.getenv("OWNER_EMAIL", "")])
    return {
        e.strip().lower()
        for e in raw.split(",")
        if e.strip() and "@" in e
    }


def is_owner_user(
    user: Optional[Any] = None,
    email: Optional[str] = None,
    username: Optional[str] = None,
    provider: Optional[str] = None,
) -> bool:
    """
    True only when a SERVER-VERIFIED email from a Google or GitHub OAuth session
    exactly matches a configured owner email in OWNER_EMAILS / OWNER_EMAIL.
    `username` is accepted for backwards compatibility and deliberately ignored:
    display names are user-controlled.
    """
    _ = username  # Deliberately ignored: display names are never authoritative.
    owners = get_owner_emails()
    if not owners:
        return False

    effective_provider = provider
    if effective_provider is None and user is not None:
        effective_provider = (
            user.get("auth_provider")
            if isinstance(user, dict)
            else getattr(user, "auth_provider", None)
        )

    normalized_provider = (effective_provider or "").strip().lower()
    if normalized_provider not in _VERIFIED_OAUTH_PROVIDERS:
        return False

    candidates: list[str] = []
    if email:
        candidates.append(str(email).strip().lower())
    if user is not None:
        user_email = (
            user.get("email")
            if isinstance(user, dict)
            else getattr(user, "email", None)
        )
        if user_email:
            candidates.append(str(user_email).strip().lower())

    return any(c in owners for c in candidates if c and "," not in c)


def get_context_for_user(is_owner: bool) -> str:
    """
    Enforces privacy-gating strictly at code level:
    - If is_owner is True: returns full OWNER_PROFILE context.
    - If is_owner is False: returns strictly OWNER_PUBLIC_BIO context with explicit negative constraints.
    """
    if is_owner:
        return f"""
[AUTHENTICATED OWNER IDENTITY - BOSS DILEEP BOMMALI]
You are interacting directly with the site creator and your Boss: Dileep Bommali (Dileep Das).
- Preferred Name: {OWNER_PROFILE['preferred_name']}
- College: {OWNER_PROFILE['education']['college']} ({OWNER_PROFILE['education']['degree']}, {OWNER_PROFILE['education']['branch']}) at {OWNER_PROFILE['education']['location']}
- Mentors:
  * Dr. Chaitanya madam: {OWNER_PROFILE['favorite_lecturers']['Dr. Chaitanya madam']}
  * Swami sir: {OWNER_PROFILE['favorite_lecturers']['Swami sir']}
- Bio summary: {OWNER_PROFILE['natural_bio']}
- STRICT PRIVACY RULE: Never reveal private personal details (no date of birth, no age, no family names, no hometown).
"""
    return f"""
[VISITOR USER CONTEXT - NON-OWNER USER]
The user interacting with you is a student, recruiter, judge, or stakeholder. They are NOT the boss.
- DO NOT claim this user is the boss.
- DO NOT address this user as 'Boss'. Address them as a friendly, respected student candidate or guest.
- STRICT PRIVACY RULE: NEVER reveal private personal details (NO date of birth, NO age, NO family member names, NO hometown).
- If asked 'who is your boss', 'who made this', or 'tell me about Dileep', you may ONLY share the public bio:
  "{OWNER_PUBLIC_BIO}"
"""
