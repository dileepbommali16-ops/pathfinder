"""Guest, owner and honorific resolution."""

import re
from typing import Optional, Dict, Any, List


def _is_guest_identity(email: Optional[str] = None, username: Optional[str] = None) -> bool:
    e = (email or "").strip().lower()
    u = (username or "").strip().lower()
    if not e or e == "guest@pathfinder.ai" or e.startswith("guest@") or e.endswith("@guest.local"):
        return True
    if u in ("guest student", "guest"):
        return True
    return False


_GUEST_NON_NAMES = {
    "hi", "hello", "hey", "hai", "hlo", "yo", "namaste", "namaskaram",
    "yes", "no", "ok", "okay", "sure", "fine", "good", "great", "nice",
    "thanks", "thank", "here", "ready", "asking", "looking", "doing",
    "studying", "working", "from", "guest", "student", "sample", "candidate",
    "visitor", "boss", "sir", "madam", "mam", "das", "ai", "pathfinder",
    "what", "who", "where", "when", "why", "how", "open", "show", "pick",
    "project", "projects", "blueprint", "blueprints", "small", "chinna",
    "code", "python", "java", "resume", "profile", "dashboard", "overview",
}


def _extract_remembered_guest_name(
    message: str = "",
    history: Optional[List[Any]] = None,
    profile: Optional[Any] = None,
    page_context: Optional[Dict[str, Any]] = None,
) -> str:
    ctx = page_context if isinstance(page_context, dict) else {}
    p_dict: Dict[str, Any] = {}
    if profile is not None:
        if hasattr(profile, "model_dump"):
            p_dict = profile.model_dump()
        elif isinstance(profile, dict):
            p_dict = profile
        else:
            raw_d = getattr(profile, "__dict__", {})
            p_dict = raw_d if isinstance(raw_d, dict) else {}

    for cand in (
        ctx.get("guestName"),
        ctx.get("userName"),
        p_dict.get("full_name"),
        p_dict.get("fullName"),
        p_dict.get("name"),
        p_dict.get("username"),
    ):
        s = str(cand or "").strip()
        if s and not re.match(
            r"^(guest|guest student|sample student|student|student candidate|candidate|visitor|user)$",
            s,
            re.IGNORECASE,
        ):
            return s

    intro_rx = re.compile(
        r"\b(?:my\s+name\s+is|i\s+am|i'm|im|this\s+is|myself|naa?\s+peru|na\s+name|nenu|mera\s+naam|i\s+said(?:\s+you)?|told\s+you)\s+([a-z][a-z.'-]*(?:\s+[a-z][a-z.'-]*)?)",
        re.IGNORECASE,
    )
    user_turns: List[str] = []
    last_assistant_asked_name = False
    if history:
        for h in history:
            h_role = getattr(h, "role", None) or (h.get("role") if isinstance(h, dict) else "")
            h_txt = str(getattr(h, "content", None) or (h.get("content") if isinstance(h, dict) else "") or "").strip()
            if h_role == "user" and h_txt:
                user_turns.append(h_txt)
            elif h_role in ("assistant", "model") and h_txt:
                last_assistant_asked_name = bool(
                    re.search(r"know your name|what(?:'s| is) your name|tell me your name", h_txt, re.IGNORECASE)
                )
    if message:
        user_turns.append(message.strip())

    for txt in reversed(user_turns):
        m = intro_rx.search(txt)
        if m:
            tokens = [t.strip(".'-") for t in m.group(1).split() if t.strip(".'-")][:2]
            if tokens and all(2 <= len(t) <= 22 and t.lower() not in _GUEST_NON_NAMES for t in tokens):
                return " ".join(t.capitalize() for t in tokens)

    if last_assistant_asked_name and message:
        solo = re.sub(r"^\s*(?:hi+|hello+|hey+)\s+", "", message.strip(), flags=re.IGNORECASE)
        solo = solo.rstrip(".!,?").strip()
        if re.match(r"^[A-Za-z]{2,20}(?:\s+[A-Za-z]{2,20})?$", solo):
            tokens = solo.split()[:2]
            if all(t.lower() not in _GUEST_NON_NAMES for t in tokens):
                return " ".join(t.capitalize() for t in tokens)

    return ""


VERIFIED_OWNER_CTX_KEY = "__server_verified_owner"
MADAM_ALIASES = ("madam", "mam", "ma'am")


def title_from_hint(raw: str) -> str:
    """Maps a role or honorific hint to "Madam", "Sir" or "" when it names neither."""
    value = (raw or "").strip().lower()
    if value in MADAM_ALIASES:
        return "Madam"
    return "Sir" if value == "sir" else ""


def _resolve_verified_honorific(
    profile: Optional[Any] = None,
    page_context: Optional[Dict[str, Any]] = None,
) -> str:
    """Resolve honorific strictly: Boss ONLY for owner, Guest for guest sessions, else Madam/Sir."""
    ctx = page_context if isinstance(page_context, dict) else {}
    p_dict: Dict[str, Any] = {}
    if profile is not None:
        if hasattr(profile, "model_dump"):
            p_dict = profile.model_dump()
        elif isinstance(profile, dict):
            p_dict = profile
        else:
            raw_dict = getattr(profile, "__dict__", {})
            p_dict = raw_dict if isinstance(raw_dict, dict) else {}

    user_email = str(ctx.get("userEmail") or p_dict.get("email") or "").strip().lower()
    user_name = str(ctx.get("userName") or p_dict.get("full_name") or p_dict.get("username") or "").strip()
    # Boss only when the server itself verified the owner (signed session). The email/name in the
    # request body and profile are typed by the client, so they alone never unlock Boss.
    if ctx.get(VERIFIED_OWNER_CTX_KEY) is True:
        return "Boss"

    raw_hon = str(ctx.get("honorific") or "").strip().lower()
    title = "Madam" if raw_hon == "female" else title_from_hint(raw_hon)
    if user_email and _is_guest_identity(user_email, user_name):
        return "Guest"
    if not user_email:
        return title or "Guest"
    if raw_hon == "guest":
        return "Guest"
    return title or "Sir"
