import threading
import time
from types import SimpleNamespace

import pytest

from backend import gemini_engine as ge
from backend.models import Roadmap


@pytest.mark.parametrize("relay,budget", [("", 9.5), ("https://relay.invalid", 19.0)])
@pytest.mark.parametrize("strict", [False, True])
def test_slow_sdk_stays_within_budget(monkeypatch, relay, budget, strict):
    release = threading.Event()

    def rest_fails(**_):
        raise RuntimeError("rest failed")

    client = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **_: release.wait(40)))
    monkeypatch.setattr(ge, "call_gemini_rest", rest_fails)
    monkeypatch.setattr(ge, "get_gemini_client", lambda: client)
    monkeypatch.setattr(ge, "_resolve_gemini_api_keys", lambda: ["test-key"])
    monkeypatch.setattr(ge, "_resolve_edge_gemini_relay_url", lambda: relay)
    monkeypatch.setattr(ge, "_refresh_candidate_models", lambda n=4: ["m1", "m2"][:n])
    monkeypatch.setattr(ge, "_GEMINI_DIRECT_GEO_BLOCKED_UNTIL", 0.0)

    started = time.perf_counter()
    try:
        if strict:
            result, model, error = ge.generate_strict_json_evaluation("p", Roadmap, "s")
            assert result is None and error
        else:
            assert isinstance(ge.generate_structured_ai("p", Roadmap), Roadmap)
    finally:
        release.set()
    assert time.perf_counter() - started < budget + 1.0
@pytest.mark.parametrize("strict", [False, True])
def test_stalled_calls_do_not_starve_fast_call(monkeypatch, strict):
    from backend import gemini_structured as gs

    release = threading.Event()
    stalled_started = threading.Barrier(9)

    def stalled_generate(**_):
        stalled_started.wait(timeout=5.0)
        release.wait(40.0)
        return SimpleNamespace(text="{}")

    stalled_client = SimpleNamespace(models=SimpleNamespace(generate_content=stalled_generate))

    # Saturate with 8 concurrent stalled SDK calls that time out quickly
    stalled_failures = []

    def run_stalled():
        try:
            gs._generate_within(stalled_client, time.perf_counter() + 0.05, model="m1", contents="x")
            stalled_failures.append("expected TimeoutError")
        except TimeoutError:
            pass
        except Exception as exc:
            stalled_failures.append(repr(exc))

    threads = [threading.Thread(target=run_stalled, daemon=True) for _ in range(8)]
    for t in threads:
        t.start()
    stalled_started.wait(timeout=5.0)
    for t in threads:
        t.join(timeout=2.0)
    assert not stalled_failures

    # All 8 stalled workers are still blocked on `release`; now submit a fast call
    # with a fresh 9.5-second budget through either generation path.
    fast_payload = (
        '{"headline": "Fast Path", "skill_gaps": ["DSA"], "weekly_actions": ["Week 1: Arrays"]}'
    )
    fast_client = SimpleNamespace(
        models=SimpleNamespace(generate_content=lambda **_: SimpleNamespace(text=fast_payload))
    )

    def rest_fails(**_):
        raise RuntimeError("rest failed")

    monkeypatch.setattr(ge, "call_gemini_rest", rest_fails)
    monkeypatch.setattr(ge, "get_gemini_client", lambda: fast_client)
    monkeypatch.setattr(ge, "_resolve_gemini_api_keys", lambda: ["test-key"])
    monkeypatch.setattr(ge, "_resolve_edge_gemini_relay_url", lambda: "")
    monkeypatch.setattr(ge, "_refresh_candidate_models", lambda n=4: ["m1"])
    monkeypatch.setattr(ge, "_GEMINI_DIRECT_GEO_BLOCKED_UNTIL", 0.0)

    started = time.perf_counter()
    try:
        if strict:
            result, model, error = ge.generate_strict_json_evaluation("p", Roadmap, "s")
            assert isinstance(result, Roadmap)
            assert model == "m1"
            assert error is None
        else:
            result = ge.generate_structured_ai("p", Roadmap)
            assert isinstance(result, Roadmap)
            assert result.headline == "Fast Path"
    finally:
        release.set()

    assert time.perf_counter() - started < 2.0


def test_get_gemini_client_bounds_timeout_and_retries(monkeypatch):
    captured = {}

    class FakeHttpOptions:
        def __init__(self, **kwargs):
            captured["http_options"] = kwargs

    class FakeHttpRetryOptions:
        def __init__(self, **kwargs):
            captured["retry_options"] = kwargs

    class FakeClient:
        def __init__(self, **kwargs):
            captured["client"] = kwargs

    monkeypatch.setattr(ge, "_client", None)
    monkeypatch.setattr(ge, "_client_key", None)
    monkeypatch.setattr(ge, "_resolve_gemini_api_key", lambda: "test-key")
    monkeypatch.setattr(ge, "genai", SimpleNamespace(Client=FakeClient))
    monkeypatch.setattr(
        ge,
        "types",
        SimpleNamespace(HttpOptions=FakeHttpOptions, HttpRetryOptions=FakeHttpRetryOptions),
    )

    client = ge.get_gemini_client()
    assert client is not None
    assert captured["http_options"]["timeout"] <= 9000
    assert captured["retry_options"]["attempts"] == 1
