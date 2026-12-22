"""
Voice agent auxiliary TTS route.
Synthesizes verbatim 24kHz Puck PCM audio via gemini-4-live (with gemini-3.8-live and 3.8 TTS fallback).
"""
import asyncio
import logging
import base64
import math
import re
import struct
import time
from collections import OrderedDict
from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException, Request

logger = logging.getLogger("agent.routes.voice")

router = APIRouter(prefix="/api", tags=["voice"])

_TTS_CACHE_MAX = 64
_TTS_PCM_CACHE: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_TTS_INFLIGHT: Dict[str, asyncio.Task] = {}
_TTS_LIVE_SEM: Optional[asyncio.Semaphore] = None
_TTS_CONCURRENCY_SEM: Optional[asyncio.Semaphore] = None
_LIVE_TTS_COOLDOWN_UNTIL: float = 0.0
_UNARY_TTS_COOLDOWN_UNTIL: float = 0.0
_LIVE_TTS_GEO_BLOCKED_UNTIL: float = 0.0
_UNARY_TTS_GEO_BLOCKED_UNTIL: float = 0.0
_LIVE_MODEL_UNAVAILABLE_UNTIL: Dict[str, float] = {}


def _is_geo_blocked_error(err_lower: str) -> bool:
    return (
        "location is not supported" in err_lower
        or "failed_precondition" in err_lower
        or ("1007" in err_lower and "location" in err_lower)
    )

STANDARD_GREETING_PHRASES = (
    "Hi Boss! What can I do for you?",
    "Hi Boss, I'm here!",
    "Hi Madam! What can I do for you?",
    "Hi Madam, I'm here!",
    "Hi Sir! What can I do for you?",
    "Hi Sir, I'm here!",
    "Hi! What can I do for you? May I know your name?",
    "Hi there! What can I do for you? Tell me your name once and I'll remember it!",
    "I'm DAS, your assistant.",
)


def _get_tts_live_sem() -> asyncio.Semaphore:
    global _TTS_LIVE_SEM
    if _TTS_LIVE_SEM is None:
        _TTS_LIVE_SEM = asyncio.Semaphore(6)
    return _TTS_LIVE_SEM


def _get_tts_semaphore() -> asyncio.Semaphore:
    global _TTS_CONCURRENCY_SEM
    if _TTS_CONCURRENCY_SEM is None:
        _TTS_CONCURRENCY_SEM = asyncio.Semaphore(8)
    return _TTS_CONCURRENCY_SEM


def _chunk_rms_and_peak_int16(pcm_bytes: bytes) -> tuple[float, int]:
    even = len(pcm_bytes) - (len(pcm_bytes) % 2)
    if even <= 0:
        return 0.0, 0
    samples = struct.unpack(f"<{even // 2}h", pcm_bytes[:even])
    sum_sq = 0
    peak = 0
    for s in samples:
        a = abs(s)
        if a > peak:
            peak = a
        sum_sq += s * s
    rms = math.sqrt(sum_sq / len(samples)) / 32768.0
    return rms, peak


def _clean_pcm_edges(pcm_bytes: bytes, sample_rate: int = 24000) -> bytes:
    """Trims excess trailing silence and applies smooth fade-in/out ramps to eliminate clicks or buzz."""
    even = len(pcm_bytes) - (len(pcm_bytes) % 2)
    if even <= 0:
        return b""
    samples = list(struct.unpack(f"<{even // 2}h", pcm_bytes[:even]))
    # Trim trailing digital silence down to at most 80ms padding
    last_active = len(samples) - 1
    while last_active > 0 and abs(samples[last_active]) < 64:
        last_active -= 1
    max_tail_pad = int(max(8000, sample_rate) * 0.08)
    end_idx = min(len(samples), last_active + 1 + max_tail_pad)
    samples = samples[:end_idx]
    if not samples:
        return b""

    fade_in = min(len(samples) // 4, int(max(8000, sample_rate) * 0.005))
    fade_out = min(len(samples) // 4, int(max(8000, sample_rate) * 0.015))
    for i in range(fade_in):
        samples[i] = int(samples[i] * (i / max(1, fade_in)))
    for i in range(fade_out):
        idx = len(samples) - 1 - i
        samples[idx] = int(samples[idx] * (i / max(1, fade_out)))
    return struct.pack(f"<{len(samples)}h", *samples)


def _strip_wav_header_if_present(raw_bytes: bytes) -> tuple[bytes, int]:
    """Walks RIFF chunks strictly and returns ONLY the PCM 'data' chunk (stripping trailing C2PA/metadata)."""
    if not raw_bytes:
        return b"", 24000
    sample_rate = 24000
    if len(raw_bytes) > 44 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE":
        pos = 12
        found_data: Optional[bytes] = None
        while pos + 8 <= len(raw_bytes):
            chunk_id = raw_bytes[pos : pos + 4]
            chunk_size = struct.unpack("<I", raw_bytes[pos + 4 : pos + 8])[0]
            body_start = pos + 8
            body_end = min(len(raw_bytes), body_start + chunk_size)
            if chunk_id == b"fmt " and body_end - body_start >= 16:
                parsed_rate = struct.unpack("<I", raw_bytes[body_start + 4 : body_start + 8])[0]
                if 8000 <= parsed_rate <= 96000:
                    sample_rate = parsed_rate
            elif chunk_id == b"data":
                found_data = raw_bytes[body_start:body_end]
                break
            pos = body_start + chunk_size + (chunk_size % 2)
        if found_data is not None:
            return found_data[: len(found_data) - (len(found_data) % 2)], sample_rate
        parsed_rate = int.from_bytes(raw_bytes[24:28], "little")
        if 8000 <= parsed_rate <= 96000:
            sample_rate = parsed_rate
        pcm_fallback = raw_bytes[44:]
        return pcm_fallback[: len(pcm_fallback) - (len(pcm_fallback) % 2)], sample_rate
    return raw_bytes[: len(raw_bytes) - (len(raw_bytes) % 2)], sample_rate


async def _synthesize_puck_via_38_unary_fallback(text: str, keys: list) -> Optional[Dict[str, Any]]:
    """Fallback unary Gemini 3.8 TTS using Puck voice when Live TTS is unavailable (isolated unary 429 cooldown)."""
    global _UNARY_TTS_COOLDOWN_UNTIL, _UNARY_TTS_GEO_BLOCKED_UNTIL
    now_m = time.monotonic()
    if now_m < _UNARY_TTS_COOLDOWN_UNTIL or now_m < _UNARY_TTS_GEO_BLOCKED_UNTIL:
        return None

    from google import genai
    from google.genai import types
    from backend.agent.puck_voice import get_puck_speech_config
    from backend.config.key_resolver import mark_gemini_key_rate_limited, promote_gemini_key

    unary_models = ("gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts")
    quota_hit_keys = 0
    for key in keys:
        client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=key)
        model_429s = 0
        for tts_model in unary_models:
            try:
                cfg = types.GenerateContentConfig(
                    response_modalities=["AUDIO"],
                    speech_config=get_puck_speech_config(),
                    automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                )
                resp = await asyncio.wait_for(
                    asyncio.to_thread(
                        client.models.generate_content,
                        model=tts_model,
                        contents=text,
                        config=cfg,
                    ),
                    timeout=12.0,
                )
                pcm_chunks = bytearray()
                sample_rate = 24000
                candidates = getattr(resp, "candidates", None) or []
                for cand in candidates:
                    content = getattr(cand, "content", None)
                    parts = getattr(content, "parts", None) or []
                    for part in parts:
                        inline = getattr(part, "inline_data", None)
                        raw_data = getattr(inline, "data", None) if inline else None
                        if raw_data:
                            if isinstance(raw_data, str):
                                raw_data = base64.b64decode(raw_data)
                            cleaned_pcm, detected_rate = _strip_wav_header_if_present(bytes(raw_data))
                            sample_rate = detected_rate
                            pcm_chunks.extend(cleaned_pcm)
                if pcm_chunks:
                    polished = _clean_pcm_edges(bytes(pcm_chunks), sample_rate)
                    if polished:
                        promote_gemini_key(key)
                        return {
                            "pcm_base64": base64.b64encode(polished).decode("utf-8"),
                            "sample_rate": sample_rate,
                            "voice": "Puck",
                        }
            except Exception as exc:
                err_l = repr(exc).lower()
                if _is_geo_blocked_error(err_l):
                    _UNARY_TTS_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
                    logger.info("[Voice TTS Unary %s] region geo-blocked; delegating to Vercel edge TTS (600s fast-path).", tts_model)
                    return None
                is_quota = "429" in err_l or "resource_exhausted" in err_l or "quota" in err_l
                if is_quota:
                    model_429s += 1
                    logger.info("[Voice TTS Unary %s] quota failover triggered; trying next model/key.", tts_model)
                    continue
                if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                    mark_gemini_key_rate_limited(key, 3600.0)
                    break
                if isinstance(exc, asyncio.TimeoutError) or "timeout" in err_l:
                    logger.warning("[Voice TTS Unary %s] timed out after 12s", tts_model)
                    continue
                logger.warning("[Voice TTS Unary %s] failed: %r", tts_model, exc)
                continue
        if model_429s >= len(unary_models):
            mark_gemini_key_rate_limited(key, 45.0)
            quota_hit_keys += 1

    if keys and quota_hit_keys >= len(keys):
        _UNARY_TTS_COOLDOWN_UNTIL = time.monotonic() + 35.0
    return None


def _normalize_tts_text(raw_text: str) -> str:
    """Converts symbols and Big-O notation into clean spoken English and collapses consecutive repeats."""
    txt = (raw_text or "").split("|||")[0].strip()
    if not txt:
        return ""
    # Replace complexity / math notations before removing brackets so neural TTS never stutters on symbols
    txt = re.sub(r"O\(\s*n(?:\s*\*\s*|\s+)log\s*n\s*\)", "Big O of n log n", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*log\s*n\s*\)", "Big O of log n", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*n\s*(?:²|\^2)\s*\)", "Big O of n squared", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*n\s*\*\s*k\s*\)", "Big O of n times k", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*m\s*\+\s*n\s*\)", "Big O of m plus n", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*n\s*\)", "Big O of n", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*1\s*\)", "Big O of 1", txt, flags=re.IGNORECASE)
    txt = re.sub(r"O\(\s*k\s*\)", "Big O of k", txt, flags=re.IGNORECASE)
    txt = re.sub(r"\[([^\[\]]{1,40})\]", r"\1", txt)
    txt = re.sub(r"[\U00010000-\U0010FFFF\u2600-\u27BF\uFE0F\u200D]", " ", txt)
    txt = re.sub(r"[*_#`>|~]", " ", txt)
    txt = re.sub(r"\s+", " ", txt).strip()
    # Collapse consecutive duplicated words/short phrases and duplicated consecutive sentences
    txt = re.sub(r"\b(\w+(?:\s+\w+){0,4})(?:\s+\1\b)+", r"\1", txt, flags=re.IGNORECASE)
    txt = re.sub(r"([^.!?]{6,240}[.!?])\s*\1+", r"\1", txt, flags=re.IGNORECASE)
    if len(txt) > 1100:
        cutoff = txt.rfind(".", 0, 1100)
        txt = txt[: cutoff + 1].strip() if cutoff >= 320 else txt[:1100].strip()
    return txt


async def _synthesize_puck_via_38_live_unlocked(text: str) -> Optional[Dict[str, Any]]:
    """Synthesize clean verbatim 24kHz PCM speech via genuine gemini-4-live / gemini-3.8-live Puck voice first."""
    from google import genai
    from google.genai import types
    from backend.config.key_resolver import (
        get_gemini_key_candidates,
        mark_gemini_key_rate_limited,
        promote_gemini_key,
    )
    from backend.agent.puck_voice import LIVE_MODEL, LIVE_MODEL_CANDIDATES, get_puck_speech_config

    text = _normalize_tts_text(text)
    if not text:
        return None

    keys = get_gemini_key_candidates()
    if not keys:
        return None

    cfg = types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        speech_config=get_puck_speech_config(),
        system_instruction=types.Content(
            parts=[
                types.Part.from_text(
                    text=(
                        "You are a verbatim voice narrator permanently locked to the lively male Puck voice. "
                        "Read the quoted text aloud ONCE cleanly from start to finish in smooth natural cadence. "
                        "Never repeat any phrase, symbol, or clause, and never add extra commentary."
                    )
                )
            ]
        ),
        temperature=0.3,
    )

    est_max_sec = max(4.0, min(32.0, len(text) / 8.0 + 2.5))
    max_pcm_bytes = int(est_max_sec * 48000)
    live_timeout = max(14.0, min(34.0, est_max_sec + 4.5))

    global _LIVE_TTS_COOLDOWN_UNTIL, _LIVE_TTS_GEO_BLOCKED_UNTIL
    live_sem = _get_tts_live_sem()
    now_m = time.monotonic()
    if now_m >= _LIVE_TTS_COOLDOWN_UNTIL and now_m >= _LIVE_TTS_GEO_BLOCKED_UNTIL:
        async with live_sem:
            key_candidates = list(keys) if len(keys) > 1 else [keys[0], keys[0]]
            quota_hits = 0
            geo_blocked = False
            for attempt_idx, key in enumerate(key_candidates):
                if geo_blocked:
                    break
                client = genai.Client(http_options={"api_version": "v1beta"}, api_key=key)
                ordered_models = [
                    m for m in LIVE_MODEL_CANDIDATES
                    if time.monotonic() >= _LIVE_MODEL_UNAVAILABLE_UNTIL.get(m, 0.0)
                ] or list(LIVE_MODEL_CANDIDATES)
                for model_idx, model_name in enumerate(ordered_models):
                    has_fallback_model = model_idx + 1 < len(ordered_models)
                    first_audio_deadline = min(live_timeout, 5.2) if has_fallback_model else live_timeout
                    first_audio_event = asyncio.Event()
                    try:
                        pcm_buf = bytearray()

                        async def _run_live(target_model: str = model_name):
                            try:
                                speech_seen = False
                                trailing_silent_bytes = 0
                                async with client.aio.live.connect(model=target_model, config=cfg) as session:
                                    await session.send_client_content(
                                        turns=[
                                            types.Content(
                                                role="user",
                                                parts=[types.Part.from_text(text=f'Say verbatim: "{text}"')],
                                            )
                                        ],
                                        turn_complete=True,
                                    )
                                    async for resp in session.receive():
                                        sc = resp.server_content
                                        if sc and sc.model_turn and sc.model_turn.parts:
                                            for part in sc.model_turn.parts:
                                                if part.inline_data and part.inline_data.data:
                                                    chunk = bytes(part.inline_data.data)
                                                    pcm_buf.extend(chunk)
                                                    if chunk and not first_audio_event.is_set():
                                                        first_audio_event.set()
                                                    c_rms, _ = _chunk_rms_and_peak_int16(chunk)
                                                    if c_rms >= 0.008 or len(pcm_buf) >= 24000:
                                                        speech_seen = True
                                                    if speech_seen:
                                                        if c_rms < 0.0025:
                                                            trailing_silent_bytes += len(chunk)
                                                        else:
                                                            trailing_silent_bytes = 0
                                        if sc and (
                                            (getattr(sc, "turn_complete", False) and len(pcm_buf) >= 4800)
                                            or (
                                                speech_seen
                                                and getattr(sc, "generation_complete", False)
                                                and trailing_silent_bytes >= 38400
                                                and len(pcm_buf) >= 9600
                                            )
                                            or (speech_seen and trailing_silent_bytes >= 52800)
                                            or len(pcm_buf) >= max_pcm_bytes
                                        ):
                                            break
                            finally:
                                first_audio_event.set()

                        started_mono = time.monotonic()
                        live_task = asyncio.create_task(_run_live())
                        try:
                            if has_fallback_model and live_timeout > first_audio_deadline:
                                await asyncio.wait_for(first_audio_event.wait(), timeout=first_audio_deadline)
                            remaining_timeout = max(1.0, live_timeout - (time.monotonic() - started_mono))
                            await asyncio.wait_for(live_task, timeout=remaining_timeout)
                        except BaseException:
                            if not live_task.done():
                                live_task.cancel()
                                await asyncio.gather(live_task, return_exceptions=True)
                            raise
                        raw_pcm = bytes(pcm_buf)
                        _, peak = _chunk_rms_and_peak_int16(raw_pcm)
                        if len(raw_pcm) >= 4800 and peak >= 200:
                            polished = _clean_pcm_edges(raw_pcm, 24000)
                            if polished:
                                promote_gemini_key(key)
                                return {
                                    "pcm_base64": base64.b64encode(polished).decode("utf-8"),
                                    "sample_rate": 24000,
                                    "voice": "Puck",
                                    "model": model_name,
                                }
                        logger.warning(
                            "[Voice TTS Live Puck] %s attempt#%d returned incomplete audio (bytes=%d, peak=%d)",
                            model_name,
                            attempt_idx + 1,
                            len(raw_pcm),
                            peak,
                        )
                    except Exception as exc:
                        err_s = repr(exc).lower()
                        if _is_geo_blocked_error(err_s):
                            _LIVE_TTS_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
                            logger.info(
                                "[Voice TTS Live Puck] %s region geo-blocked; delegating Live voice to Vercel direct token (600s fast-path).",
                                model_name,
                            )
                            geo_blocked = True
                            break
                        logger.warning("[Voice TTS Live Puck] %s attempt#%d failed: %r", model_name, attempt_idx + 1, exc)
                        # Classify key-specific credential/quota errors BEFORE model-wide unavailability so a bad/restricted key
                        # (which can close with WebSocket 1008) never poisons the model for valid backup keys.
                        if any(
                            tok in err_s
                            for tok in (
                                "api key not valid",
                                "api_key_invalid",
                                "api key expired",
                                "invalid api key",
                                "401",
                                "403",
                                "permission",
                                "unauthenticated",
                                "unauthorized",
                                "billing",
                            )
                        ):
                            mark_gemini_key_rate_limited(key, 3600.0)
                            break
                        if any(tok in err_s for tok in ("1011", "exhausted", "quota", "429")):
                            mark_gemini_key_rate_limited(key, 45.0)
                            quota_hits += 1
                            break
                        if has_fallback_model and (
                            isinstance(exc, asyncio.TimeoutError)
                            or any(tok in err_s for tok in ("1008", "not found", "unsupported", "not implemented", "invalid argument"))
                        ):
                            _LIVE_MODEL_UNAVAILABLE_UNTIL[model_name] = time.monotonic() + 240.0
                            continue
                        if isinstance(exc, asyncio.TimeoutError) or "timeout" in err_s:
                            if len(keys) == 1 and model_name == ordered_models[-1]:
                                break
                            continue
            if quota_hits >= len(key_candidates):
                _LIVE_TTS_COOLDOWN_UNTIL = time.monotonic() + 10.0

    # 2. Secondary fallback to unary Puck TTS only if Live attempts did not yield audio
    unary_result = await _synthesize_puck_via_38_unary_fallback(text, keys)
    if unary_result:
        return unary_result

    return None


async def prewarm_puck_greetings() -> None:
    """Silently pre-synthesizes standard role greetings via genuine gemini-3.8-live Puck ONLY (never burns 10/day unary quota)."""
    global _UNARY_TTS_COOLDOWN_UNTIL
    try:
        # Temporarily shield unary 10/day Free Tier quota during boot prewarm; only prewarm if Live Puck succeeds!
        prev_unary_cooldown = _UNARY_TTS_COOLDOWN_UNTIL
        for phrase in STANDARD_GREETING_PHRASES:
            try:
                _UNARY_TTS_COOLDOWN_UNTIL = max(_UNARY_TTS_COOLDOWN_UNTIL, time.monotonic() + 60.0)
                res = await synthesize_puck_pcm(phrase)
                if not res:
                    logger.info("[Voice Prewarm] Live Puck unavailable in this region/session; stopping boot prewarm cleanly.")
                    break
            except Exception as exc:
                logger.debug("[Voice Prewarm] skipped %r: %r", phrase, exc)
                break
            finally:
                _UNARY_TTS_COOLDOWN_UNTIL = prev_unary_cooldown
    except asyncio.CancelledError:
        raise


async def _synthesize_puck_via_38_live(text: str) -> Optional[Dict[str, Any]]:
    async with _get_tts_semaphore():
        return await _synthesize_puck_via_38_live_unlocked(text)


def _store_tts_cache(cache_key: str, synthesized: Dict[str, Any]) -> None:
    _TTS_PCM_CACHE[cache_key] = synthesized
    _TTS_PCM_CACHE.move_to_end(cache_key)
    while len(_TTS_PCM_CACHE) > _TTS_CACHE_MAX:
        _TTS_PCM_CACHE.popitem(last=False)


async def _synthesize_and_cache(cache_key: str, text: str, prefer_unary: bool = False) -> Optional[Dict[str, Any]]:
    try:
        async with _get_tts_semaphore():
            if cache_key in _TTS_PCM_CACHE:
                _TTS_PCM_CACHE.move_to_end(cache_key)
                return _TTS_PCM_CACHE[cache_key]
            synthesized: Optional[Dict[str, Any]] = None
            if prefer_unary:
                from backend.config.key_resolver import get_gemini_key_candidates
                synthesized = await _synthesize_puck_via_38_unary_fallback(text, get_gemini_key_candidates())
            if not synthesized:
                synthesized = await _synthesize_puck_via_38_live_unlocked(text)
            if synthesized:
                _store_tts_cache(cache_key, synthesized)
            return synthesized
    finally:
        _TTS_INFLIGHT.pop(cache_key, None)


async def synthesize_puck_pcm(text: str, prefer_unary: bool = False) -> Optional[Dict[str, Any]]:
    """Shared cached/inflight-deduplicated 24kHz Puck PCM synthesis helper for REST TTS and WebSocket fallback."""
    from backend.agent.puck_voice import LIVE_MODEL
    cleaned = _normalize_tts_text(text)
    if not cleaned:
        return None
    cache_key = f"Puck:{LIVE_MODEL}:{cleaned}"
    if cache_key in _TTS_PCM_CACHE:
        _TTS_PCM_CACHE.move_to_end(cache_key)
        return {"cached": True, **_TTS_PCM_CACHE[cache_key]}

    task = _TTS_INFLIGHT.get(cache_key)
    joined_inflight = task is not None and not task.done()
    if not joined_inflight:
        task = asyncio.create_task(_synthesize_and_cache(cache_key, cleaned, prefer_unary=prefer_unary))
        _TTS_INFLIGHT[cache_key] = task

    shield_timeout = max(16.0, min(36.0, len(cleaned) / 8.0 + 8.0))
    try:
        synthesized = await asyncio.wait_for(asyncio.shield(task), timeout=shield_timeout)
    except asyncio.TimeoutError:
        logger.warning("[Voice TTS] timed out waiting %.1fs for Puck synthesis", shield_timeout)
        return None
    if synthesized:
        return {"cached": joined_inflight, **synthesized}
    return None


@router.post("/voice/tts")
async def voice_tts(req: dict, request: Request):
    """Synthesize exact verbatim 24kHz Puck PCM audio via gemini-4-live / gemini-3.8-live Puck."""
    from backend.security import rate_limiter, ai_budget_manager, get_client_ip, get_session_or_client_key
    client_ip = get_client_ip(request)
    session_key = get_session_or_client_key(request)
    allowed, _ = rate_limiter.check(f"voice_tts:{session_key}", max_requests=25, window_seconds=60)
    ip_burst_ok, _ = rate_limiter.check(f"voice_tts_burst:{client_ip}", max_requests=250, window_seconds=60)
    if not allowed or not ip_burst_ok:
        raise HTTPException(status_code=429, detail="Too many voice synthesis requests. Please slow down.")
    budget_ok, _, limit = ai_budget_manager.consume(session_key)
    if not budget_ok:
        raise HTTPException(
            status_code=429,
            detail=f"Daily AI usage budget ({limit} requests/day) reached. Please try again tomorrow.",
        )
    from backend.agent.puck_voice import LIVE_MODEL
    text = (req.get("text", "") if isinstance(req, dict) else "").strip()[:1400]
    if not text:
        raise HTTPException(400, "Text is required.")

    synthesized = await synthesize_puck_pcm(text)
    if synthesized:
        return {
            "status": "ok",
            "provider": f"{LIVE_MODEL}-puck",
            **synthesized,
        }

    return {
        "status": "fallback_live",
        "text": text,
        "voice": "Puck",
        "provider": f"{LIVE_MODEL}-puck",
        "geo_blocked": (
            time.monotonic() < _LIVE_TTS_GEO_BLOCKED_UNTIL
            or time.monotonic() < _UNARY_TTS_GEO_BLOCKED_UNTIL
        ),
    }
