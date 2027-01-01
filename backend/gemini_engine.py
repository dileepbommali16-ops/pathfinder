import os
import io
import json
import re
import time
import base64
import hashlib
import hmac
import asyncio
import logging
import urllib.request
import urllib.error
from pathlib import Path
from typing import Optional, Dict, Any, List
from dotenv import load_dotenv

from backend.models import (
    StudentProfile,
    Roadmap,  # noqa: F401
    CohortInsight,  # noqa: F401
    ResumeFeedback,  # noqa: F401
)

from backend.system_instruction import (
    SYSTEM_INSTRUCTION,  # noqa: F401
)

from backend.text_match import (
    _GREETING_QUERY_PREFIX,  # noqa: F401
    _matches_exact_query,  # noqa: F401
)

from backend.identity import (
    _is_guest_identity,  # noqa: F401
    _GUEST_NON_NAMES,  # noqa: F401
    _extract_remembered_guest_name,  # noqa: F401
    VERIFIED_OWNER_CTX_KEY,  # noqa: F401
    _resolve_verified_honorific,  # noqa: F401
)

from backend.fallback_reply import (
    _calculate_similarity,  # noqa: F401
    generate_smart_fallback_reply,  # noqa: F401
)

from backend.gemini_structured import (
    local_structured_fallback,  # noqa: F401
    _build_sdk_gen_config,  # noqa: F401
    _format_json_schema_prompt,  # noqa: F401
    _handle_gemini_error,  # noqa: F401
    _build_rest_user_parts,  # noqa: F401
    generate_structured_ai,  # noqa: F401
    _extract_json_object,  # noqa: F401
    generate_strict_json_evaluation,  # noqa: F401
)

logger = logging.getLogger("pathfinder.gemini")

ROOT_DIR = Path(__file__).resolve().parent.parent
from backend.gemini_chat_context import (  # noqa: F401 - re-exported for existing callers
    BACKEND_DIR,
    get_compact_project_catalog,
    load_pathfinder_guide,
    load_system_instruction,
    prepare_chat_context,
)

# Load backend/.env first, then root .env
load_dotenv(BACKEND_DIR / ".env")
load_dotenv(ROOT_DIR / ".env")

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None
    types = None

from backend.config.key_resolver import (
    get_active_gemini_key,
    get_gemini_key_candidates,
    mark_gemini_key_rate_limited,
    promote_gemini_key,
)
GEMINI_API_KEY = get_active_gemini_key()

# Cache validated models list
_validated_gemini_models: Optional[List[str]] = None
_last_gemini_diagnostic: Dict[str, Any] = {"status": "none"}
_GEMINI_DIRECT_GEO_BLOCKED_UNTIL: float = 0.0

DISALLOWED_MODEL_PATTERNS = (
    "-tts",
    "-image",
    "imagen",
    "embed",
    "audio",
    "transcription",
    "robotics",
    "computer-use",
    "vision-preview",
    "banana",
    "argon",
    "omni",
    "experimental",
    "lyria",
    "deep-research",
    "antigravity",
)

PREFERRED_MODELS_ORDER = [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-3.6-flash",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
]


def evict_gemini_model(model: str):
    """Permanently evicts a model that returns 404 Not Found or 400 Bad Request."""
    global _validated_gemini_models
    if _validated_gemini_models and model in _validated_gemini_models:
        _validated_gemini_models = [m for m in _validated_gemini_models if m != model]
        logger.warning(f"[Gemini Engine] Evicted invalid/unsupported model '{model}'. Remaining candidates: {_validated_gemini_models}")


def promote_gemini_model(model: str):
    """Promotes a proven successful model to index 0 so future requests hit it immediately."""
    global _validated_gemini_models
    if not _validated_gemini_models:
        _validated_gemini_models = [model]
    else:
        if model in _validated_gemini_models:
            _validated_gemini_models.remove(model)
        _validated_gemini_models.insert(0, model)
        logger.info(f"[Gemini Engine] Promoted active working model '{model}' to primary position.")


def deprioritize_gemini_model(model: str):
    """Moves a temporarily overloaded model (503/429) to the back of the queue."""
    if _validated_gemini_models and model in _validated_gemini_models and len(_validated_gemini_models) > 1:
        _validated_gemini_models.remove(model)
        _validated_gemini_models.append(model)
        logger.info(f"[Gemini Engine] Deprioritized model '{model}' to end of list.")


def get_last_gemini_diagnostic() -> Dict[str, Any]:
    return _last_gemini_diagnostic


def _resolve_gemini_api_keys() -> List[str]:
    raw_env_key = os.getenv("GEMINI_API_KEY")
    if raw_env_key is not None and not raw_env_key.strip():
        return []
    candidates = get_gemini_key_candidates()
    if raw_env_key and raw_env_key.strip() and raw_env_key.strip() not in candidates:
        return [raw_env_key.strip()] + candidates
    return candidates


def _resolve_gemini_api_key() -> str:
    keys = _resolve_gemini_api_keys()
    return keys[0] if keys else ""


def get_gemini_models() -> List[str]:
    """
    Returns active Google Gemini models supporting generateContent in priority order.
    Excludes non-chat, audio/TTS, and internal preview models.
    """
    global _validated_gemini_models
    if _validated_gemini_models is not None and len(_validated_gemini_models) > 0:
        return _validated_gemini_models

    models: List[str] = []
    env_m = os.getenv("GEMINI_MODEL", "").strip()

    key = _resolve_gemini_api_key()
    if key:
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models?key={key}",
                headers={"Content-Type": "application/json"}
            )
            with urllib.request.urlopen(req, timeout=2.5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                available = [
                    m["name"].replace("models/", "")
                    for m in data.get("models", [])
                    if "generateContent" in m.get("supportedGenerationMethods", [])
                    and not any(bad in m.get("name", "").lower() for bad in DISALLOWED_MODEL_PATTERNS)
                ]
                for pref in PREFERRED_MODELS_ORDER:
                    if pref in available and pref not in models:
                        models.append(pref)
        except Exception as exc:
            logger.debug(f"[Gemini Engine] Model discovery endpoint check skipped: {exc}")

    # Standard verified models (prioritized before custom env fallback)
    for candidate in PREFERRED_MODELS_ORDER:
        if candidate not in models:
            models.append(candidate)

    if env_m and env_m not in models and not any(bad in env_m.lower() for bad in DISALLOWED_MODEL_PATTERNS):
        models.append(env_m)

    _validated_gemini_models = models
    return models


_env_startup_model = os.getenv("GEMINI_MODEL", "").strip()
GEMINI_MODELS: List[str] = list(PREFERRED_MODELS_ORDER)
if (
    _env_startup_model
    and _env_startup_model not in GEMINI_MODELS
    and not any(bad in _env_startup_model.lower() for bad in DISALLOWED_MODEL_PATTERNS)
):
    GEMINI_MODELS.append(_env_startup_model)
_client = None
_client_key: Optional[str] = None


def get_gemini_client():
    global _client, _client_key
    key = _resolve_gemini_api_key()
    if not key:
        return None
    if _client is not None and _client_key == key:
        return _client
    if genai:
        try:
            http_opts_kwargs: Dict[str, Any] = {
                "timeout": 9000,
                "api_version": "v1beta",
            }
            if hasattr(types, "HttpRetryOptions"):
                http_opts_kwargs["retry_options"] = types.HttpRetryOptions(attempts=1)
            _client = genai.Client(
                api_key=key,
                http_options=types.HttpOptions(**http_opts_kwargs),
            )
            _client_key = key
            return _client
        except Exception as exc:
            logger.warning(f"[Gemini Engine] Client init warning: {exc}")
            return None
    return None


from backend.gemini_context import (  # noqa: F401 - re-exported for existing callers
    get_detailed_project_context,
)


from backend.reliability import is_geo_blocked_error as _is_region_geo_blocked_error


def _resolve_edge_gemini_relay_url() -> str:
    """Resolves the authenticated Vercel Edge Gemini relay URL for geo-blocked regions."""
    explicit = os.getenv("EDGE_GEMINI_RELAY_URL", "").strip()
    if explicit and explicit.startswith(("https://", "http://")):
        return explicit

    is_prod = os.getenv("ENVIRONMENT", "").strip().lower() == "production" or bool(os.getenv("RENDER"))
    if not is_prod:
        return ""

    if not os.getenv("JWT_SECRET", "").strip():
        return ""

    raw_frontends = os.getenv("FRONTEND_URL", "").strip()
    vercel_origin = ""
    fallback_https = ""
    for candidate in raw_frontends.split(","):
        cleaned = candidate.strip().rstrip("/")
        if not cleaned.startswith("https://") or "localhost" in cleaned or "127.0.0.1" in cleaned:
            continue
        if cleaned.endswith(".vercel.app") and not vercel_origin:
            vercel_origin = cleaned
        elif not fallback_https:
            fallback_https = cleaned

    origin = vercel_origin or "https://pathfinder-client-fzom.vercel.app"
    if not vercel_origin and fallback_https and "pathfinderdas." not in fallback_https:
        origin = fallback_https
    return f"{origin}/api/edge-gemini"


def call_gemini_via_edge_relay(
    model: str,
    contents: List[Dict[str, Any]],
    sys_instruction: str,
    temperature: float = 0.35,
    max_output_tokens: int = 1400,
    timeout_sec: float = 9.0,
    response_mime_type: Optional[str] = None,
) -> Optional[str]:
    """Routes Gemini REST requests through Pathfinder's HMAC-authenticated Vercel Edge relay."""
    relay_url = _resolve_edge_gemini_relay_url()
    jwt_secret = os.getenv("JWT_SECRET", "").strip()
    if not relay_url or not jwt_secret:
        return None

    payload: Dict[str, Any] = {
        "model": model,
        "contents": contents,
        "sys_instruction": sys_instruction or "",
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
    }
    if response_mime_type:
        payload["response_mime_type"] = response_mime_type

    raw_body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    ts = str(int(time.time()))
    sig_bytes = hmac.new(
        jwt_secret.encode("utf-8"),
        f"edge-gemini.{ts}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).digest()
    sig = base64.urlsafe_b64encode(sig_bytes).rstrip(b"=").decode("ascii")

    req = urllib.request.Request(
        relay_url,
        data=raw_body.encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-pf-relay-ts": ts,
            "x-pf-relay-sig": sig,
        },
        method="POST",
    )
    effective_timeout = max(7.0, min(18.0, float(timeout_sec) + 4.0))
    with urllib.request.urlopen(req, timeout=effective_timeout) as resp:
        res = json.loads(resp.read().decode("utf-8"))
        text = res.get("text")
        if isinstance(text, str) and text.strip():
            return text.strip()
    return None


def call_gemini_rest(
    model: str,
    contents: List[Dict[str, Any]],
    sys_instruction: str,
    api_key: str,
    temperature: float = 0.8,
    max_output_tokens: int = 600,
    include_thinking: bool = False,
    timeout_sec: float = 6.0,
    response_mime_type: Optional[str] = None,
) -> Optional[str]:
    """Direct, high-performance REST call to Google Gemini with automatic secure Vercel relay failover on geo-block."""
    global _GEMINI_DIRECT_GEO_BLOCKED_UNTIL

    if _GEMINI_DIRECT_GEO_BLOCKED_UNTIL > time.monotonic() and _resolve_edge_gemini_relay_url():
        relayed = call_gemini_via_edge_relay(
            model=model,
            contents=contents,
            sys_instruction=sys_instruction,
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            timeout_sec=timeout_sec,
            response_mime_type=response_mime_type,
        )
        if relayed:
            return relayed
        return None

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    m_low = model.lower()
    gen_config: Dict[str, Any] = {
        "maxOutputTokens": max_output_tokens
    }
    if m_low == "gemini-3.5-flash-lite":
        gen_config["thinkingConfig"] = {"thinkingLevel": "minimal"}
    elif m_low.startswith("gemini-4-"):
        gen_config["maxOutputTokens"] = max(max_output_tokens, 2048)
        gen_config["thinkingConfig"] = {"thinkingLevel": "low"}
    else:
        gen_config["temperature"] = temperature
        # Zero thinking budget only for legacy 2.5/explicit thinking models (exclude 3.x/lite/gemma)
        if not include_thinking and "lite" not in m_low and "gemma" not in m_low and "-tts" not in m_low and any(
            tag in m_low for tag in ("thinking", "2.5")
        ):
            gen_config["thinkingConfig"] = {"thinkingBudget": 0}
    if response_mime_type and "gemma" not in m_low:
        gen_config["responseMimeType"] = response_mime_type

    payload = {
        "systemInstruction": {"parts": [{"text": sys_instruction}]},
        "contents": contents,
        "generationConfig": gen_config,
        "safetySettings": [
            {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_ONLY_HIGH"}
        ]
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        }
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            candidates = res.get("candidates", [])
            if candidates and candidates[0].get("content", {}).get("parts"):
                parts = candidates[0]["content"]["parts"]
                text_chunks = [p.get("text", "") for p in parts if "text" in p and p.get("text") and not p.get("thought")]
                if text_chunks:
                    return "".join(text_chunks).strip()
                for p in parts:
                    for k, v in p.items():
                        if isinstance(v, str) and v.strip() and k != "thought":
                            return v.strip()
        return None
    except urllib.error.HTTPError as http_err:
        if http_err.code == 400:
            err_body = ""
            try:
                err_body = http_err.read().decode("utf-8", errors="replace")
            except Exception:
                logger.debug("Ignored non-fatal error", exc_info=True)
            if _is_region_geo_blocked_error(err_body):
                _GEMINI_DIRECT_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
                if _resolve_edge_gemini_relay_url():
                    logger.info(
                        "[Gemini Engine] Direct region geo-blocked; routing via secure Vercel edge relay (600s fast-path)."
                    )
                    relayed = call_gemini_via_edge_relay(
                        model=model,
                        contents=contents,
                        sys_instruction=sys_instruction,
                        temperature=temperature,
                        max_output_tokens=max_output_tokens,
                        timeout_sec=timeout_sec,
                        response_mime_type=response_mime_type,
                    )
                    if relayed:
                        return relayed
                raise urllib.error.HTTPError(
                    http_err.url,
                    http_err.code,
                    http_err.msg,
                    http_err.hdrs,
                    io.BytesIO(err_body.encode("utf-8")),
                ) from http_err
            raise urllib.error.HTTPError(
                http_err.url,
                http_err.code,
                http_err.msg,
                http_err.hdrs,
                io.BytesIO(err_body.encode("utf-8")),
            ) from http_err
        raise


async def stream_chat_with_mentor(
    message: str,
    history: Optional[List[Any]] = None,
    profile: Optional[StudentProfile] = None,
    active_tab: Optional[str] = None,
    page_context: Optional[Dict[str, Any]] = None,
    source_out: Optional[Dict[str, str]] = None,
):
    """
    Streaming AI chat generator yielding tokens in real time over SSE.
    Queries Gemini Flash with token budgeting and automatic domain fallback.
    """
    clean_msg = message.strip() if message else ""
    if not clean_msg:
        if source_out is not None:
            source_out["source"] = "fallback"
        yield "Looks like your message was empty! What's on your mind? 😊"
        return

    sys_instruction, contents, _, clean_msg, _ = prepare_chat_context(
        message=clean_msg,
        history=history,
        profile=profile,
        active_tab=active_tab,
        page_context=page_context
    )

    api_keys = _resolve_gemini_api_keys()
    primary_model = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite").strip() or "gemini-3.1-flash-lite"
    if "2.0" in primary_model or "1.5" in primary_model or "3.5-flash" == primary_model:
        primary_model = "gemini-3.1-flash-lite"

    # 1. Primary Live streaming via Google Gemini SDK (non-blocking, with fallback key rotation)
    if api_keys and genai:
        contents_sdk = [
            {"role": c["role"], "parts": [{"text": c["parts"][0]["text"]}]}
            for c in contents
        ]
        stream_cfg_kwargs: Dict[str, Any] = {
            "system_instruction": sys_instruction,
            "temperature": 0.7,
            "max_output_tokens": 600,
        }
        if hasattr(types, "AutomaticFunctionCallingConfig"):
            stream_cfg_kwargs["automatic_function_calling"] = types.AutomaticFunctionCallingConfig(disable=True)
        # *-lite models reject ThinkingConfig with 400 INVALID_ARGUMENT
        if hasattr(types, "ThinkingConfig") and "lite" not in primary_model.lower():
            stream_cfg_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)

        _STREAM_DONE = object()
        for api_key in api_keys:
            try:
                client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=10000))
                response_stream = await asyncio.to_thread(
                    client.models.generate_content_stream,
                    model=primary_model,
                    contents=contents_sdk,
                    config=types.GenerateContentConfig(**stream_cfg_kwargs),
                )
                stream_iter = iter(response_stream)
                token_streamed = False
                while True:
                    chunk = await asyncio.to_thread(next, stream_iter, _STREAM_DONE)
                    if chunk is _STREAM_DONE:
                        break
                    txt = getattr(chunk, "text", "") or ""
                    if txt:
                        if not token_streamed and source_out is not None:
                            source_out["source"] = "ai"
                        token_streamed = True
                        yield txt

                if token_streamed:
                    promote_gemini_key(api_key)
                    return
            except Exception as e:
                err_l = str(e).lower()
                if "429" in err_l or "resource_exhausted" in err_l or "quota" in err_l:
                    mark_gemini_key_rate_limited(api_key, 45.0)
                logger.warning(f"[Gemini Stream] Live SDK stream notice ({primary_model}): {e}. Trying fallback.")

    # Honest fallback: emit the complete grounded fallback reply immediately without simulated typing delay
    if source_out is not None:
        source_out["source"] = "fallback"
    fallback_reply = generate_smart_fallback_reply(
        message=clean_msg,
        history=history,
        profile=profile,
        active_tab=active_tab,
        page_context=page_context
    )
    if fallback_reply:
        yield fallback_reply


def chat_with_mentor(
    message: str,
    history: Optional[List[Any]] = None,
    profile: Optional[StudentProfile] = None,
    active_tab: Optional[str] = None,
    page_context: Optional[Dict[str, Any]] = None,
    return_meta: bool = False,
    live_frame_base64: Optional[str] = None,
    camera_active: bool = False,
) -> Any:
    """
    Main conversational AI entrypoint.
    Every user message routes directly to live LLMs (Gemini primary, OpenRouter fallback)
    with token-budgeted knowledge, candidate profile grounding, live optional camera frames, and tool iteration caps.
    """
    t_start = time.perf_counter()
    global _last_gemini_diagnostic
    api_keys = _resolve_gemini_api_keys()
    clean_msg = message.strip() if message else ""

    if not clean_msg:
        empty_text = "Looks like your message was empty! What's on your mind? 😊"
        if return_meta:
            return empty_text, {"prep_ms": 0.0, "gemini_call_ms": 0.0, "novelty_ms": 0.0, "model_used": "none"}
        return empty_text

    # Strict deterministic 4-role Hi greetings (Boss / Madam / Sir / Guest with remembered name)
    if _matches_exact_query(
        clean_msg,
        r"(?:(?:hi+|hello+|hey+|namaste|good ?(?:morning|afternoon|evening)|yo+|hola|sup|hai+|hlo+|namaskaram)(?: (?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?|das(?: ai)?)",
    ):
        hon_now = _resolve_verified_honorific(profile, page_context)
        has_prior = bool(history and len(history) > 0)
        if hon_now == "Guest":
            guest_nm = _extract_remembered_guest_name(clean_msg, history, profile, page_context)
            if guest_nm:
                hi_reply = (
                    f"Hi {guest_nm}, I'm right here!"
                    if has_prior
                    else f"Hi {guest_nm}! What can I do for you?"
                )
            else:
                hi_reply = (
                    "Hi there! What can I do for you? Tell me your name once and I'll remember it!"
                    if has_prior
                    else "Hi! What can I do for you? May I know your name?"
                )
        elif has_prior:
            hi_reply = f"Hi {hon_now}, I'm here!"
        else:
            hi_reply = f"Hi {hon_now}! What can I do for you?"
        if return_meta:
            return hi_reply, {"prep_ms": 0.1, "gemini_call_ms": 0.0, "novelty_ms": 0.0, "model_used": "deterministic-hi-rule"}
        return hi_reply

    if _matches_exact_query(
        clean_msg,
        _GREETING_QUERY_PREFIX
        + r"(?:who (?:am i|i am|i ?m)|what(?:'s| is) my name|do you know (?:who i (?:am|m)|me)|nenu evaru)",
    ):
        hon_now = _resolve_verified_honorific(profile, page_context)
        cand_name = (getattr(profile, "name", None) or "").strip() if profile else ""
        if hon_now == "Boss":
            id_reply = "You're Boss — Bommali Dileep, my creator and the architect of Pathfinder 2.0!"
        elif hon_now == "Guest":
            guest_nm = _extract_remembered_guest_name(clean_msg, history, profile, page_context)
            if guest_nm:
                id_reply = f"You're {guest_nm}! I remember your name — how can I help you on Pathfinder 2.0 today?"
            else:
                id_reply = "You're exploring Pathfinder 2.0 in a Guest session — tell me your name once and I'll remember it!"
        elif cand_name and cand_name.lower() != "student":
            id_reply = f"You're {cand_name}, signed in as {hon_now} on Pathfinder 2.0!"
        else:
            id_reply = f"You're signed in as {hon_now} on Pathfinder 2.0! How can I help you today?"
        if return_meta:
            return id_reply, {"prep_ms": 0.1, "gemini_call_ms": 0.0, "novelty_ms": 0.0, "model_used": "deterministic-identity-rule"}
        return id_reply

    sys_instruction, contents, _, clean_msg, prior_assistant_replies = prepare_chat_context(
        message=clean_msg,
        history=history,
        profile=profile,
        active_tab=active_tab,
        page_context=page_context
    )

    recent_assistant_texts = prior_assistant_replies[-3:]

    def evaluate_and_enforce_novelty(candidate_text: str, model_used: str) -> str:
        if not recent_assistant_texts:
            return candidate_text
        max_sim = max((_calculate_similarity(candidate_text, past) for past in recent_assistant_texts), default=0.0)
        if max_sim <= 0.80:
            return candidate_text

        logger.info(f"[Gemini Engine] Repeat detected ({max_sim:.2f} similarity with prior turns). Re-generating...")
        steered_instruction = (
            f"{sys_instruction}\n\n"
            "[CRITICAL OVERRIDE: The user previously received an answer with similar phrasing or structure. "
            "You MUST approach this from a completely fresh angle, using different analogies, novel examples, "
            "and distinct sentence patterns. Do not repeat previous points.]"
        )
        try:
            active_k = _resolve_gemini_api_key()
            if active_k:
                fresh_reply = call_gemini_rest(
                    model=model_used,
                    contents=contents,
                    sys_instruction=steered_instruction,
                    api_key=active_k,
                    temperature=0.9,
                    max_output_tokens=600,
                    include_thinking=False,
                    timeout_sec=5.0
                )
                if fresh_reply and fresh_reply.strip():
                    return fresh_reply.strip()
        except Exception as retry_err:
            logger.warning(f"[Gemini Engine] Novelty re-generation warning: {retry_err}")
        return candidate_text

    prep_ms = round((time.perf_counter() - t_start) * 1000, 2)
    attempts_log = []
    gemini_call_ms = 0.0
    model_used = "none"

    # Execute with low-latency attempts across primary Gemini models (12s budget across up to 4 models)
    models_to_try = list(get_gemini_models())[:4]
    region_geo_blocked = False
    if api_keys:
        for model in models_to_try:
            if region_geo_blocked:
                break
            tried_keys_for_model: set[str] = set()
            while True:
                remaining = 12.0 - (time.perf_counter() - t_start)
                if remaining <= 0.5:
                    logger.info("[Gemini Engine] Time budget reached (12.0s), switching to intelligent fallback.")
                    break
                cur_key = next((k for k in _resolve_gemini_api_keys() if k not in tried_keys_for_model), "")
                if not cur_key:
                    break
                tried_keys_for_model.add(cur_key)

                t_call_start = time.perf_counter()
                try:
                    reply = call_gemini_rest(
                        model=model,
                        contents=contents,
                        sys_instruction=sys_instruction,
                        api_key=cur_key,
                        temperature=0.35,
                        max_output_tokens=600,
                        include_thinking=False,
                        timeout_sec=min(5.0, remaining)
                    )
                    call_duration = round((time.perf_counter() - t_call_start) * 1000, 2)
                    attempts_log.append({"model": model, "duration_ms": call_duration, "status": "ok" if reply else "empty"})
                    if reply and reply.strip():
                        promote_gemini_key(cur_key)
                        promote_gemini_model(model)
                        _last_gemini_diagnostic = {"status": "success", "model": model, "duration_ms": call_duration}
                        model_used = model
                        gemini_call_ms = call_duration

                        t_nov_start = time.perf_counter()
                        final_reply = evaluate_and_enforce_novelty(reply.strip(), model)
                        novelty_ms = round((time.perf_counter() - t_nov_start) * 1000, 2)

                        meta = {
                            "prep_ms": prep_ms,
                            "gemini_call_ms": gemini_call_ms,
                            "novelty_ms": novelty_ms,
                            "model_used": model_used,
                            "attempts": attempts_log,
                            "status": "success"
                        }
                        if return_meta:
                            return final_reply, meta
                        return final_reply
                    break
                except urllib.error.HTTPError as http_err:
                    call_duration = round((time.perf_counter() - t_call_start) * 1000, 2)
                    err_body = ""
                    try:
                        err_body = http_err.read().decode("utf-8", errors="replace")
                    except Exception:
                        logger.debug("Ignored non-fatal error", exc_info=True)
                    sanitized_body = re.sub(r"key=[a-zA-Z0-9_\-]+", "key=[REDACTED]", err_body[:300])
                    attempts_log.append({"model": model, "duration_ms": call_duration, "status": f"HTTP {http_err.code}"})
                    logger.warning(
                        f"[Gemini Engine] Model '{model}' HTTP {http_err.code} ({http_err.reason}) in {call_duration}ms: {sanitized_body}."
                    )
                    if http_err.code in (401, 403) or (http_err.code == 400 and "api key not valid" in err_body.lower()):
                        mark_gemini_key_rate_limited(cur_key, 3600.0)
                        if any(k not in tried_keys_for_model for k in _resolve_gemini_api_keys()) and (12.0 - (time.perf_counter() - t_start)) > 0.5:
                            continue
                        break
                    elif http_err.code == 400 and _is_region_geo_blocked_error(err_body):
                        logger.info("[Gemini Engine] Region geo-blocked (HTTP 400 location unsupported); failing fast.")
                        _last_gemini_diagnostic = {"status": "geo_blocked", "attempts": attempts_log[-4:]}
                        region_geo_blocked = True
                        break
                    elif http_err.code in (400, 404):
                        evict_gemini_model(model)
                        break
                    elif http_err.code == 429:
                        mark_gemini_key_rate_limited(cur_key, 45.0)
                        has_more_keys = any(k not in tried_keys_for_model for k in _resolve_gemini_api_keys())
                        if has_more_keys and (12.0 - (time.perf_counter() - t_start)) > 0.5:
                            logger.warning(f"[Gemini Engine] Model '{model}' rate-limited (HTTP 429). Rotating to backup key.")
                            continue
                        logger.warning(f"[Gemini Engine] Model '{model}' rate-limited (HTTP 429). Deprioritizing and trying next model.")
                        deprioritize_gemini_model(model)
                        break
                    elif http_err.code == 503:
                        deprioritize_gemini_model(model)
                        break
                    break
                except Exception as exc:
                    call_duration = round((time.perf_counter() - t_call_start) * 1000, 2)
                    attempts_log.append({"model": model, "duration_ms": call_duration, "status": f"Exception {type(exc).__name__}"})
                    logger.warning(
                        f"[Gemini Engine] Model '{model}' exception in {call_duration}ms: {exc}."
                    )
                    err_low = str(exc).lower()
                    if "429" in err_low or "resource_exhausted" in err_low or "quota" in err_low:
                        mark_gemini_key_rate_limited(cur_key, 45.0)
                        has_more_keys = any(k not in tried_keys_for_model for k in _resolve_gemini_api_keys())
                        if has_more_keys and (12.0 - (time.perf_counter() - t_start)) > 0.5:
                            continue
                    deprioritize_gemini_model(model)
                    break
            if (12.0 - (time.perf_counter() - t_start)) <= 0.5:
                break

    # All Gemini models unavailable - serve rich grounded domain knowledge engine
    if not region_geo_blocked:
        _last_gemini_diagnostic = {
            "status": "fallback",
            "attempts": attempts_log[-4:],
        }
    logger.warning("[Gemini Engine] Gemini models unavailable. Serving domain knowledge fallback.")
    fallback_reply = generate_smart_fallback_reply(
        message=clean_msg,
        history=history,
        profile=profile,
        active_tab=active_tab,
        page_context=page_context,
    )
    meta = {
        "prep_ms": prep_ms,
        "gemini_call_ms": gemini_call_ms,
        "novelty_ms": 0.0,
        "model_used": "domain-knowledge-engine",
        "attempts": attempts_log,
        "status": "fallback",
    }
    if return_meta:
        return fallback_reply, meta
    return fallback_reply


def _refresh_candidate_models(limit: int = 4) -> List[str]:
    global _validated_gemini_models
    models = list(get_gemini_models())[:limit]
    if not models:
        _validated_gemini_models = None
        models = list(get_gemini_models())[:limit]
    return models


# Career mentor agent entrypoint
