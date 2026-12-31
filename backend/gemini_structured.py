"""Structured-JSON Gemini generation, split out of gemini_engine.

Shared state is read through the engine module at call time, so patches on
``backend.gemini_engine`` keep applying. Import these names from gemini_engine.
"""
import base64
import json
import re
import threading
import time
from typing import Any, Dict, List, Optional, Type

from pydantic import BaseModel

from backend.models import CohortInsight, ResumeFeedback, Roadmap


def _engine():
    from backend import gemini_engine
    return gemini_engine


def _generate_within(client: Any, deadline: float, **kwargs: Any) -> Any:
    """SDK generate_content that stops waiting when the request budget runs out.

    Uses an isolated daemon thread per call so timed-out transport calls cannot
    saturate a shared worker pool and block later requests.
    """
    remaining = deadline - time.perf_counter()
    if remaining <= 0.0:
        raise TimeoutError("SDK request timeout: budget exhausted")

    done = threading.Event()
    outcome: Dict[str, Any] = {}

    def _run() -> None:
        try:
            outcome["value"] = client.models.generate_content(**kwargs)
        except Exception as exc:
            outcome["error"] = exc
        finally:
            done.set()

    worker = threading.Thread(target=_run, name="gemini-sdk-call", daemon=True)
    worker.start()
    if not done.wait(timeout=remaining):
        raise TimeoutError("SDK request timeout: budget exhausted")
    if "error" in outcome:
        raise outcome["error"]
    if "value" not in outcome:
        raise RuntimeError("SDK worker terminated unexpectedly")
    return outcome["value"]


def local_structured_fallback(schema: Type[BaseModel]) -> BaseModel:
    if schema is Roadmap:
        return Roadmap(
            headline="6-Week Strategic Placement Acceleration Roadmap",
            skill_gaps=["Pattern-based DSA consistency", "System design & API portfolio project", "STAR interview storytelling"],
            weekly_actions=[
                "Week 1: Solve 15 high-frequency Array, String & HashMap problems. Log every suboptimal time complexity.",
                "Week 2: Complete Two-Pointer, Sliding Window, and Monotonic Stack patterns.",
                "Week 3: Build and deploy a flagship full-stack application with OpenAPI docs, auth, and automated tests.",
                "Week 4: Review Core CS subjects: OS (processes, threads, deadlocks), DBMS (indexing, ACID, normalization), and Networks (TCP vs UDP, HTTP/HTTPS).",
                "Week 5: Complete 3 timed mock coding rounds and prepare 4 STAR behavioral stories.",
                "Week 6: Tailor ATS resume to target company job descriptions and request referrals."
            ]
        )
    if schema is CohortInsight:
        return CohortInsight(
            headline="Synthetic Dataset Pipeline Summary (AI Commentary Offline)",
            summary=(
                "Live AI commentary is temporarily unavailable. In the 972-record synthetic placement dataset "
                "(50.9% placement rate in the 2026 slice, 42.5% overall), higher CGPA, zero active backlogs, "
                "and completed internships show the strongest correlation with placement status."
            ),
            actions=[
                "Filter your exact branch and graduation year above to inspect real table distributions",
                "Resolve active backlogs and complete structured DSA pattern drills",
                "Re-run AI insight once the backend reconnects for tailored commentary"
            ]
        )
    if schema is ResumeFeedback:
        return ResumeFeedback(
            score=0,
            recruiter_readiness_tier="AI Audit Offline",
            verdict="Live AI Resume Audit Unavailable (No Score Fabricated)",
            manager_critique=(
                "Live AI resume scoring is temporarily unavailable, so no fake ATS score was generated. "
                "Retry the audit in a moment to grade your actual resume content."
            ),
            strengths=[],
            improvements=[
                "Re-run the ATS scan once the AI service reconnects to compute a real score from your resume.",
                "Ensure every project bullet follows Google's X-Y-Z format (Accomplished X as measured by Y by doing Z) with verifiable GitHub links."
            ],
            missing_skills=[],
        )
    raise ValueError(f"No fallback for {schema.__name__}")


def _build_sdk_gen_config(
    *,
    model: str,
    schema: Type[BaseModel],
    system_instruction: Optional[str] = None,
    temperature: float = 0.2,
    max_output_tokens: int = 2400,
    use_response_schema: bool = False,
):
    ge = _engine()
    m_low = model.lower()
    kwargs: Dict[str, Any] = {
        "response_mime_type": "application/json",
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
    }
    if use_response_schema:
        kwargs["response_schema"] = schema
    if system_instruction:
        kwargs["system_instruction"] = system_instruction
    if hasattr(ge.types, "AutomaticFunctionCallingConfig"):
        kwargs["automatic_function_calling"] = ge.types.AutomaticFunctionCallingConfig(disable=True)
    if hasattr(ge.types, "ThinkingConfig") and "lite" not in m_low and "gemma" not in m_low:
        kwargs["thinking_config"] = ge.types.ThinkingConfig(thinking_budget=0)
    return ge.types.GenerateContentConfig(**kwargs)


def _format_json_schema_prompt(prompt: str, schema: Type[BaseModel]) -> str:
    schema_json = json.dumps(schema.model_json_schema(), indent=2)
    return (
        f"{prompt}\n\n"
        "Respond with ONLY a single valid JSON object matching this JSON Schema (no markdown fences):\n"
        f"{schema_json}"
    )


def _handle_gemini_error(model: str, exc: Exception, stage: str, api_key: Optional[str] = None) -> str:
    ge = _engine()
    err_str = str(exc)
    err_low = err_str.lower()
    is_quota = "429" in err_low or "resource_exhausted" in err_low or "quota" in err_low
    if is_quota and api_key:
        ge.mark_gemini_key_rate_limited(api_key, 45.0)
    if ge._is_region_geo_blocked_error(err_low):
        ge.logger.info(f"{stage} '{model}' region geo-blocked; skipping model eviction.")
        return f"{model}: region geo-blocked"
    if "deadline" not in err_low and (
        "404" in err_low or "not found" in err_low or "no longer available" in err_low
    ):
        ge.evict_gemini_model(model)
    elif "503" in err_low or is_quota or "timeout" in err_low or "504" in err_low:
        ge.deprioritize_gemini_model(model)
    ge.logger.warning(f"{stage} '{model}' failed: {exc}")
    return f"{model}: {err_str}"


def _build_rest_user_parts(json_prompt: str, pdf_bytes: Optional[bytes]) -> Optional[List[Dict[str, Any]]]:
    ge = _engine()
    if pdf_bytes is None:
        return [{"text": json_prompt}]
    if len(pdf_bytes) <= 3_500_000 and (ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL > time.monotonic() or ge._resolve_edge_gemini_relay_url()):
        return [
            {"inlineData": {"mimeType": "application/pdf", "data": base64.b64encode(pdf_bytes).decode("ascii")}},
            {"text": json_prompt},
        ]
    return None


def generate_structured_ai(prompt: str, schema: Type[BaseModel], pdf_bytes: Optional[bytes] = None) -> BaseModel:
    ge = _engine()
    relay_enabled = bool(ge._resolve_edge_gemini_relay_url())
    t_deadline = time.perf_counter() + (19.0 if relay_enabled else 9.5)
    api_keys = ge._resolve_gemini_api_keys()
    json_prompt = ge._format_json_schema_prompt(prompt, schema)
    rest_parts = ge._build_rest_user_parts(json_prompt, pdf_bytes)

    if api_keys and rest_parts is not None:
        for model in ge._refresh_candidate_models(3):
            tried_keys: set[str] = set()
            relay_wide_failure = False
            while True:
                remaining = t_deadline - time.perf_counter()
                if remaining <= 0.8:
                    break
                cur_key = next((k for k in ge._resolve_gemini_api_keys() if k not in tried_keys), "")
                if not cur_key:
                    break
                tried_keys.add(cur_key)
                try:
                    text = ge.call_gemini_rest(
                        model=model,
                        contents=[{"role": "user", "parts": rest_parts}],
                        sys_instruction="Return ONLY valid raw JSON matching the requested schema.",
                        api_key=cur_key,
                        temperature=0.25,
                        max_output_tokens=2400,
                        include_thinking=False,
                        timeout_sec=min(14.0 if relay_enabled else 6.5, remaining),
                        response_mime_type="application/json",
                    )
                except Exception as exc:
                    err_low = str(exc).lower()
                    if relay_enabled and ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL > time.monotonic():
                        relay_wide_failure = True
                        ge._handle_gemini_error(model, exc, "[Structured AI] Relay", api_key=cur_key)
                        break
                    if any(tok in err_low for tok in ("api key not valid", "401", "403", "permission")):
                        ge.mark_gemini_key_rate_limited(cur_key, 3600.0)
                        if any(k not in tried_keys for k in ge._resolve_gemini_api_keys()):
                            continue
                    is_quota = "429" in err_low or "resource_exhausted" in err_low or "quota" in err_low
                    if is_quota:
                        ge.mark_gemini_key_rate_limited(cur_key, 45.0)
                        if any(k not in tried_keys for k in ge._resolve_gemini_api_keys()):
                            continue
                    ge._handle_gemini_error(model, exc, "[Structured AI] REST", api_key=cur_key)
                    break

                raw_dict = ge._extract_json_object(text or "")
                if raw_dict is not None:
                    try:
                        validated = schema.model_validate(raw_dict)
                        ge.promote_gemini_key(cur_key)
                        ge.promote_gemini_model(model)
                        return validated
                    except Exception as val_exc:
                        ge.logger.warning(f"[Structured AI] Schema validation failed for '{model}': {val_exc}")
                else:
                    ge.logger.warning(f"[Structured AI] Invalid/unparseable JSON returned by '{model}'; trying next model.")
                break
            if relay_wide_failure:
                break

    client = ge.get_gemini_client()
    if client and ge.genai and ge.types and time.perf_counter() < t_deadline and ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL <= time.monotonic():
        contents: Any = (
            [ge.types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"), json_prompt]
            if pdf_bytes
            else json_prompt
        )
        for model in ge._refresh_candidate_models(2):
            if time.perf_counter() >= t_deadline:
                break
            try:
                response = _generate_within(
                    client,
                    t_deadline,
                    model=model,
                    contents=contents,
                    config=ge._build_sdk_gen_config(
                        model=model,
                        schema=schema,
                        temperature=0.25,
                        max_output_tokens=1600,
                    ),
                )
                raw_dict = ge._extract_json_object(getattr(response, "text", "") or "")
                if raw_dict is not None:
                    ge.promote_gemini_model(model)
                    return schema.model_validate(raw_dict)
            except Exception as exc:
                ge._handle_gemini_error(model, exc, "[Structured AI] SDK", api_key=ge._resolve_gemini_api_key())

    return ge.local_structured_fallback(schema)


def _extract_json_object(raw_text: str) -> Optional[Dict[str, Any]]:
    """Extracts and parses the first JSON object from an LLM response string."""
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        if cleaned.endswith("```"):
            cleaned = cleaned[:-3].rstrip()
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(cleaned[start : end + 1])
                return parsed if isinstance(parsed, dict) else None
            except Exception:
                return None
    return None


def generate_strict_json_evaluation(
    prompt: str,
    schema: Type[BaseModel],
    system_instruction: str,
    pdf_bytes: Optional[bytes] = None,
) -> tuple[Optional[BaseModel], Optional[str], Optional[str]]:
    """
    Calls live Gemini models to produce a strictly validated Pydantic object.
    Uses low-latency REST JSON mode first (~2s) to avoid server-side schema-grammar stalls,
    with SDK fallback for multimodal PDF bytes. Never returns synthetic fallback responses.
    """
    ge = _engine()
    api_keys = ge._resolve_gemini_api_keys()
    if not api_keys:
        return None, None, "GEMINI_API_KEY not configured"

    relay_enabled = bool(ge._resolve_edge_gemini_relay_url())
    t_deadline = time.perf_counter() + (19.0 if relay_enabled else 9.5)
    last_error = "No Gemini models available"
    json_prompt = ge._format_json_schema_prompt(prompt, schema)
    rest_parts = ge._build_rest_user_parts(json_prompt, pdf_bytes)

    # 1. Fast REST JSON-mode path (bypasses 11s+ server-side response_schema grammar compilation stalls)
    if rest_parts is not None:
        for model in ge._refresh_candidate_models(3):
            tried_keys: set[str] = set()
            relay_wide_failure = False
            while True:
                remaining = t_deadline - time.perf_counter()
                if remaining <= 0.8:
                    last_error = f"{last_error}; strict evaluation deadline reached"
                    break
                cur_key = next((k for k in ge._resolve_gemini_api_keys() if k not in tried_keys), "")
                if not cur_key:
                    break
                tried_keys.add(cur_key)
                try:
                    text = ge.call_gemini_rest(
                        model=model,
                        contents=[{"role": "user", "parts": rest_parts}],
                        sys_instruction=system_instruction,
                        api_key=cur_key,
                        temperature=0.15,
                        max_output_tokens=3200,
                        include_thinking=False,
                        timeout_sec=min(14.0 if relay_enabled else 6.5, remaining),
                        response_mime_type="application/json",
                    )
                except Exception as exc:
                    err_low = str(exc).lower()
                    if relay_enabled and ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL > time.monotonic():
                        relay_wide_failure = True
                        last_error = ge._handle_gemini_error(model, exc, "[Strict Evaluation] Relay", api_key=cur_key)
                        break
                    if any(tok in err_low for tok in ("api key not valid", "401", "403", "permission")):
                        ge.mark_gemini_key_rate_limited(cur_key, 3600.0)
                        if any(k not in tried_keys for k in ge._resolve_gemini_api_keys()):
                            last_error = f"{model}: {exc}"
                            continue
                    is_quota = "429" in err_low or "resource_exhausted" in err_low or "quota" in err_low
                    if is_quota:
                        ge.mark_gemini_key_rate_limited(cur_key, 45.0)
                        if any(k not in tried_keys for k in ge._resolve_gemini_api_keys()):
                            last_error = f"{model}: {exc}"
                            continue
                    last_error = ge._handle_gemini_error(model, exc, "[Strict Evaluation] REST", api_key=cur_key)
                    break

                raw_dict = ge._extract_json_object(text or "")
                if raw_dict is not None:
                    try:
                        validated = schema.model_validate(raw_dict)
                        ge.promote_gemini_key(cur_key)
                        ge.promote_gemini_model(model)
                        return validated, model, None
                    except Exception as val_exc:
                        last_error = f"{model}: schema validation failed: {val_exc}"
                        ge.logger.warning(f"[Strict Evaluation] Schema validation failed for '{model}': {val_exc}")
                else:
                    last_error = f"{model}: unparseable JSON"
                    ge.logger.warning(f"[Strict Evaluation] Unparseable JSON from '{model}'; trying next model.")
                break
            if relay_wide_failure:
                break

    # 2. SDK path (required for binary PDF bytes or secondary retry if budget remains)
    client = ge.get_gemini_client()
    if client and ge.genai and ge.types and time.perf_counter() < t_deadline and ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL <= time.monotonic():
        sdk_contents: Any = (
            [ge.types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"), json_prompt]
            if pdf_bytes
            else json_prompt
        )
        for model in ge._refresh_candidate_models(2):
            if time.perf_counter() >= t_deadline:
                last_error = f"{last_error}; strict evaluation deadline reached"
                break
            try:
                response = _generate_within(
                    client,
                    t_deadline,
                    model=model,
                    contents=sdk_contents,
                    config=ge._build_sdk_gen_config(
                        model=model,
                        schema=schema,
                        system_instruction=system_instruction,
                        temperature=0.15,
                        max_output_tokens=1600,
                    ),
                )
                raw_dict = ge._extract_json_object(getattr(response, "text", "") or "")
                if raw_dict is not None:
                    ge.promote_gemini_model(model)
                    return schema.model_validate(raw_dict), model, None
                last_error = f"{model}: empty structured output"
            except Exception as exc:
                last_error = ge._handle_gemini_error(model, exc, "[Strict Evaluation] SDK", api_key=ge._resolve_gemini_api_key())

    return None, None, last_error
