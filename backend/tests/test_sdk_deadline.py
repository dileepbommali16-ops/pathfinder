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
