import asyncio
import time
from collections.abc import Callable

from google import genai
from google.genai import types

from backend.agent.das_tools import DAS_TOOLS
from backend.agent.live_identity import live_logger
from backend.agent.live_instructions import get_das_system_instruction
from backend.agent.live_proxy_helpers import _FALLBACK_BUDGET_SEC, _fallback_attempt_timeout
from backend.config.key_resolver import (
    get_gemini_key_candidates,
    mark_gemini_key_rate_limited,
    promote_gemini_key,
)
from backend.reliability import is_geo_blocked_error


async def run_rest_tool_loop(
    initial_contents: list,
    model_candidates: tuple,
    extra_instruction: str,
    user_role: str,
    guest_name: str,
    execute_tool_call: Callable,
    get_rest_geo_blocked_until: Callable[[], float],
    set_rest_geo_blocked_until: Callable[[float], None],
    honorific_label: Callable[[str, str], str],
) -> str:
    """Executes up to 3 tool-calling rounds via Gemini REST for fallback turns."""
    sys_prompt = get_das_system_instruction(user_role, guest_name=guest_name)
    hon_lbl = honorific_label(user_role, guest_name)
    if hon_lbl == "Boss":
        hon_rule = "CRITICAL ADDRESSING RULE: You are speaking with Boss (verified owner). Address him warmly as 'Boss'."
    elif user_role == "guest":
        if guest_name:
            hon_rule = f"CRITICAL ADDRESSING RULE: This guest visitor's name is '{guest_name}'. Address them warmly as '{guest_name}' and NEVER ask for their name again! NEVER call them 'Boss'!"
        else:
            hon_rule = "CRITICAL ADDRESSING RULE: You are speaking with a welcome guest visitor. Ask their name once politely if unknown; once shared, remember it permanently and NEVER ask again. NEVER call them 'Boss'!"
    else:
        hon_rule = f"CRITICAL ADDRESSING RULE: You are speaking with a visitor, NOT Boss Dileep. Strictly address them ONLY as '{hon_lbl}'. NEVER call them 'Boss'!"
    sys_prompt = f"{sys_prompt}\n\n{hon_rule}"
    if extra_instruction:
        sys_prompt = f"{sys_prompt}\n\n{extra_instruction}"
    if time.monotonic() < get_rest_geo_blocked_until():
        return ""
    contents = list(initial_contents)
    for round_idx in range(3):
        round_resp = None
        round_deadline = time.monotonic() + _FALLBACK_BUDGET_SEC
        for api_key in get_gemini_key_candidates():
            if _fallback_attempt_timeout(round_deadline, 4.5) <= 0.0:
                break
            rest_client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=api_key)
            for m_name in model_candidates:
                attempt_timeout = _fallback_attempt_timeout(round_deadline, 4.5)
                if attempt_timeout <= 0.0:
                    break
                try:
                    round_resp = await asyncio.wait_for(
                        asyncio.to_thread(
                            rest_client.models.generate_content,
                            model=m_name,
                            contents=contents,
                            config=types.GenerateContentConfig(
                                system_instruction=sys_prompt,
                                tools=DAS_TOOLS,
                                automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                                temperature=0.3,
                                max_output_tokens=800,
                            ),
                        ),
                        timeout=attempt_timeout,
                    )
                    if round_resp:
                        promote_gemini_key(api_key)
                        break
                except Exception as loop_err:
                    err_l = repr(loop_err).lower()
                    if is_geo_blocked_error(err_l):
                        set_rest_geo_blocked_until(time.monotonic() + 600.0)
                        live_logger.warning("[REST Tool Loop] region geo-blocked; cooling 600s for instant edge failover.")
                        return ""
                    live_logger.debug(f"[REST Tool Loop {m_name} r={round_idx}] skipped: {loop_err}")
                    if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                        mark_gemini_key_rate_limited(api_key, 3600.0)
                        break
                    if any(tok in err_l for tok in ("429", "resource_exhausted", "quota")):
                        mark_gemini_key_rate_limited(api_key, 45.0)
                        break
                    if isinstance(loop_err, asyncio.TimeoutError) or "timeout" in err_l:
                        mark_gemini_key_rate_limited(api_key, 90.0)
                        break
            if round_resp:
                break

        if not round_resp:
            break

        fn_calls = getattr(round_resp, "function_calls", None)
        if fn_calls:
            candidates = getattr(round_resp, "candidates", None) or []
            if candidates and getattr(candidates[0], "content", None):
                contents.append(candidates[0].content)
            fn_parts = []
            for f_idx, fc in enumerate(fn_calls):
                f_res = await execute_tool_call(
                    fc.name,
                    dict(fc.args or {}),
                    f"rest_{round_idx}_{f_idx}_{int(time.monotonic() * 1000)}",
                    active_sess=None,
                )
                fn_parts.append(
                    types.Part.from_function_response(
                        name=fc.name,
                        response=f_res if isinstance(f_res, dict) else {"result": str(f_res)},
                    )
                )
            contents.append(types.Content(role="user", parts=fn_parts))
            continue

        text = (getattr(round_resp, "text", None) or "").strip()
        if text:
            return text
        break
    return ""
