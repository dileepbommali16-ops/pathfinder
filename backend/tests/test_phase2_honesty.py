"""
Phase 2 Honesty & Transparency verification tests:
- Task 2.1: Honest fallback reply labeling (`source: "ai" | "fallback"`) and no simulated typing sleep.
- Task 2.3: No import-time `init_database()` side effect in `backend/database.py`.
- Task 2.5: Live `/api/health` ml_service accuracy metadata consistency.
"""

import backend.tests  # noqa: F401

import inspect
import os
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.api import app  # noqa: E402
from backend.database import init_database  # noqa: E402
from backend import gemini_engine  # noqa: E402


class TestPhase2Honesty(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_database()
        cls.client = TestClient(app)

    def test_2_1_chat_fallback_is_honestly_labeled(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "", "OPENROUTER_API_KEY": ""}, clear=False), \
             patch.object(gemini_engine, "_resolve_gemini_api_keys", return_value=[]):
            resp = self.client.post(
                "/api/chat",
                json={"message": "How should I prepare for DSA interviews?"},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertEqual(data.get("source"), "fallback")
            self.assertIs(data.get("fallback"), True)
            self.assertTrue(bool((data.get("reply") or "").strip()))

    def test_2_1_stream_fallback_has_no_simulated_sleep_and_labels_source(self):
        src = inspect.getsource(gemini_engine.stream_chat_with_mentor)
        self.assertNotIn("sleep(0.003)", src)

        with patch.dict(os.environ, {"GEMINI_API_KEY": "", "OPENROUTER_API_KEY": ""}, clear=False), \
             patch.object(gemini_engine, "_resolve_gemini_api_keys", return_value=[]):
            resp = self.client.post(
                "/api/chat/stream",
                json={"message": "Give me a quick SQL tip."},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.text
            self.assertIn('"source": "fallback"', body)
            self.assertIn('"fallback": true', body)

    def test_2_3_database_module_has_no_import_time_init_call(self):
        db_src = (ROOT / "backend" / "database.py").read_text(encoding="utf-8")
        # Ensure module-level auto-init block is removed; lifespan in backend/api.py calls init_database().
        self.assertNotIn("Startup schema initialization deferred", db_src)
        api_src = (ROOT / "backend" / "api.py").read_text(encoding="utf-8")
        self.assertIn("init_database()", api_src)

    def test_2_2_unmeasured_project_latency_and_current_claims_are_removed(self):
        claim_pattern = re.compile(r"\b80\s*ms\b|\b15\s*(?:µa|ua)\b", re.IGNORECASE)
        claim_sources = (
            ROOT / "backend" / "site_knowledge.py",
            ROOT / "data" / "projects.json",
            ROOT / "client" / "src" / "data" / "projectCatalog.ts",
            ROOT / ".kombai" / "fix-plan" / "PATHFINDER_FIX_PLAN.md",
        )
        for path in claim_sources:
            with self.subTest(path=path.relative_to(ROOT)):
                self.assertIsNone(claim_pattern.search(path.read_text(encoding="utf-8")))

    def test_2_5_health_reports_dynamic_synthetic_dataset_metadata(self):
        resp = self.client.get("/api/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        ml = data["ml_service"]
        dataset = data["dataset"]
        self.assertEqual(ml["validation_method"], "5_fold_stratified_cross_validation")
        self.assertIn("synthetic_placement_dataset", ml["dataset_type"])
        if dataset["total_records"] > 0:
            self.assertEqual(
                ml["dataset_type"],
                f"{dataset['total_records']}_record_synthetic_placement_dataset",
            )


if __name__ == "__main__":
    unittest.main()
