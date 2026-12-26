"""Identity and factual-lookup helpers for the live WebSocket."""

import asyncio
from google import genai
from google.genai import types
from backend.agent.slide_intents import (
    SLIDE_ORDER,  # noqa: F401
    SLIDE_NUMBER_MAP,  # noqa: F401
    SLIDE_GROUND_TRUTH,  # noqa: F401
    _SLIDE_WORD_TO_NUM,  # noqa: F401
    _ALL_SLIDES_RE,  # noqa: F401
    _BREVITY_RE,  # noqa: F401
    _EXPLICIT_TOUR_RE,  # noqa: F401
    _NAVIGATION_INTENT_RE,  # noqa: F401
    _SLIDE_CHANGING_ACTIONS,  # noqa: F401
    NAV_NOT_REQUESTED,  # noqa: F401
    DAS_RECONNECTING_MESSAGE,  # noqa: F401
    _norm_text,  # noqa: F401
    is_brief_summary_request,  # noqa: F401
    is_navigation_request,  # noqa: F401
    is_slide_changing_tool_call,  # noqa: F401
    extract_requested_slides,  # noqa: F401
    build_slide_walkthrough_prompt,  # noqa: F401
)
from backend.agent.das_tools import (
    DAS_TOOLS,  # noqa: F401
)
from backend.agent.live_instructions import (  # noqa: F401 - re-exported for existing callers
    USER_LENGTH_AND_SCOPE_RULES,
    get_das_system_instruction,
)
import httpx
import logging
from urllib.parse import quote
from backend.config.key_resolver import (
    get_gemini_key_candidates,
    mark_gemini_key_rate_limited,
    promote_gemini_key,
)


live_logger = logging.getLogger("pathfinder.live_proxy")


async def _lookup_factual_info_async(query: str) -> dict:
    """Fast grounded lookup via Gemini Google Search with Wikipedia REST fallback."""
    clean_q = (query or "").strip()
    if not clean_q:
        return {"status": "empty", "summary": "No query provided."}

    # 1. Try Wikipedia search + summary (fast ~250ms, exact entity matching, zero quota usage)
    try:
        async with httpx.AsyncClient(timeout=2.2, headers={"User-Agent": "PathfinderDAS/2.0"}) as client:
            search_resp = await client.get(
                "https://en.wikipedia.org/w/api.php",
                params={"action": "query", "list": "search", "srsearch": clean_q, "srlimit": 2, "format": "json"},
            )
            if search_resp.status_code == 200:
                hits = ((search_resp.json() or {}).get("query") or {}).get("search") or []
                if hits:
                    title = hits[0].get("title", "")
                    if title:
                        sum_resp = await client.get(
                            f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(title)}"
                        )
                        if sum_resp.status_code == 200:
                            sdata = sum_resp.json() or {}
                            extract = (sdata.get("extract") or "").strip()
                            if extract:
                                return {
                                    "status": "ok",
                                    "source": "wikipedia",
                                    "entity": title,
                                    "summary": extract[:900],
                                }
    except Exception as wiki_err:
        live_logger.debug(f"[Factual Lookup] Wikipedia lookup skipped: {wiki_err}")

    # 2. Fallback to Gemini + Google Search grounding (SDK requires deadline >= 10000ms)
    for key in get_gemini_key_candidates():
        client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=key)
        for fallback_model in ("gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-3.8-flash"):
            try:
                resp = await asyncio.wait_for(
                    asyncio.to_thread(
                        client.models.generate_content,
                        model=fallback_model,
                        contents=f"Give a concise, factual 2-3 sentence encyclopedic summary of exactly: {clean_q}. Do not confuse with similar names.",
                        config=types.GenerateContentConfig(
                            tools=[types.Tool(google_search=types.GoogleSearch())],
                            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                            temperature=0.1,
                        ),
                    ),
                    timeout=5.0,
                )
                txt = (getattr(resp, "text", None) or "").strip()
                if txt:
                    promote_gemini_key(key)
                    return {"status": "ok", "source": "google_search", "entity": clean_q, "summary": txt[:900]}
            except Exception as g_err:
                err_l = repr(g_err).lower()
                live_logger.debug(f"[Factual Lookup] Gemini search fallback ({fallback_model}) skipped: {g_err}")
                if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                    mark_gemini_key_rate_limited(key, 3600.0)
                    break
                if any(tok in err_l for tok in ("429", "resource_exhausted", "quota")):
                    mark_gemini_key_rate_limited(key, 45.0)
                    break
                if isinstance(g_err, asyncio.TimeoutError) or "timeout" in err_l:
                    mark_gemini_key_rate_limited(key, 90.0)

    return {"status": "unavailable", "entity": clean_q, "summary": f"Answer '{clean_q}' directly using verified encyclopedic knowledge without substituting another person."}


def _resolve_ws_identity(
    raw_role: str,
    user_email: str,
    raw_ws_name: str,
    verified_email: str,
    verified_provider: str,
) -> tuple[str, bool, bool, str]:
    from backend.owner_profile import is_owner_user
    from backend.security import safe_display_name

    clean_email = (user_email or "").strip().lower()
    clean_role = (raw_role or "guest").lower().strip()
    clean_name = safe_display_name(raw_ws_name)

    guest_name = (
        ""
        if clean_name.lower() in (
            "",
            "guest",
            "guest student",
            "sample student",
            "student",
            "visitor",
            "candidate",
        )
        else clean_name
    )

    is_owner = is_owner_user(
        email=verified_email,
        provider=verified_provider,
    )

    is_guest = (
        not clean_email
        or clean_email == "guest@pathfinder.ai"
        or clean_email.startswith("guest@")
        or clean_email.endswith("@guest.local")
    )

    if is_owner:
        user_role = "boss"
    elif is_guest or clean_role == "guest":
        user_role = "guest"
    elif clean_role in ("madam", "mam", "ma'am"):
        user_role = "madam"
    else:
        user_role = "sir"

    return user_role, is_owner, is_guest, guest_name
