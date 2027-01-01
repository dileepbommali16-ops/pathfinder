import base64
import struct
import time

from fastapi import WebSocket
from starlette.websockets import WebSocketState

# Fallback calls stop trying more keys/models once this many seconds are spent, so the user is not left waiting.
_FALLBACK_BUDGET_SEC = 8.0
_FALLBACK_MIN_ATTEMPT_SEC = 0.75
_FALLBACK_AUDIO_TIMEOUT_SEC = 6.0
_WS_PCM_CHUNK_BYTES = 24000  # 0.5s of 24kHz 16-bit mono PCM (~32KB base64 per WS frame)


def _fallback_attempt_timeout(deadline: float, per_call_cap: float) -> float:
    """Seconds the next fallback attempt may take, or 0.0 when the budget is spent."""
    remaining = deadline - time.monotonic()
    return min(per_call_cap, remaining) if remaining >= _FALLBACK_MIN_ATTEMPT_SEC else 0.0


async def _send_chunked_pcm_b64(
    websocket: WebSocket,
    pcm_b64: str,
    sample_rate: int,
    turn_id: int,
    client_turn_id: int = 0,
) -> int:
    """Streams base64 PCM across bounded WebSocket frames so large replies never hit 1009 Message Too Big."""
    if not pcm_b64 or websocket.client_state == WebSocketState.DISCONNECTED:
        return 0
    try:
        raw_bytes = base64.b64decode(pcm_b64)
    except Exception:
        return 0
    even_len = len(raw_bytes) - (len(raw_bytes) % 2)
    if even_len <= 0:
        return 0
    raw_bytes = raw_bytes[:even_len]
    sent_chunks = 0
    for offset in range(0, even_len, _WS_PCM_CHUNK_BYTES):
        if websocket.client_state == WebSocketState.DISCONNECTED:
            break
        chunk = raw_bytes[offset : offset + _WS_PCM_CHUNK_BYTES]
        chunk_even = len(chunk) - (len(chunk) % 2)
        if chunk_even <= 0:
            continue
        payload = {
            "type": "audio",
            "voice": "DAS Neural",
            "sample_rate": int(sample_rate or 24000),
            "pcm_base64": base64.b64encode(chunk[:chunk_even]).decode("utf-8"),
            "turn_id": turn_id,
        }
        if client_turn_id > 0:
            payload["client_turn_id"] = client_turn_id
        await websocket.send_json(payload)
        sent_chunks += 1
    return sent_chunks


def _append_rolling_pcm(buf: bytearray, pcm_bytes: bytes, max_bytes: int) -> None:
    """Append PCM16 bytes as a rolling window so long idle streams never freeze subsequent speech."""
    if not pcm_bytes or max_bytes <= 1:
        return
    limit = max_bytes - (max_bytes % 2)
    if len(pcm_bytes) >= limit:
        tail = pcm_bytes[-limit:]
        buf[:] = tail[len(tail) % 2 :]
        return
    buf.extend(pcm_bytes)
    overflow = len(buf) - limit
    if overflow > 0:
        overflow += overflow % 2
        del buf[:overflow]


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    """Wraps raw 16-bit mono PCM bytes into a standard 44-byte RIFF/WAVE payload for Gemini REST audio fallback."""
    even_len = len(pcm_bytes) - (len(pcm_bytes) % 2)
    payload = pcm_bytes[:even_len]
    channels = 1
    bits_per_sample = 16
    byte_rate = sample_rate * channels * (bits_per_sample // 8)
    block_align = channels * (bits_per_sample // 8)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(payload),
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits_per_sample,
        b"data",
        len(payload),
    )
    return header + payload


async def _verify_ws_token_identity(
    ws_token: str,
) -> tuple[str, str, str]:
    """
    Verify Pathfinder signed OAuth session.
    Return verified email, username and provider.
    """
    if not ws_token:
        return "", "", ""

    from backend.oauth import verify_signed_session_token

    session = verify_signed_session_token(ws_token)

    if not session or not session.is_authenticated:
        return "", "", ""

    provider = (session.auth_provider or "").strip().lower()

    if provider not in {"google", "github"}:
        return "", "", ""

    return (
        (session.email or "").strip().lower(),
        (session.username or "").strip(),
        provider,
    )
