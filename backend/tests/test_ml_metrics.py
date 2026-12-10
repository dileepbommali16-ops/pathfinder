import unittest

from backend import ml_metrics
from backend.security import AIUsageBudgetManager, ai_budget_manager, DEFAULT_DAILY_AI_LIMIT


class TestMLMetrics(unittest.TestCase):
    def setUp(self):
        ml_metrics.reset_cv_metrics_cache()

    def test_cv_accuracy_is_measured_not_hardcoded(self):
        result = ml_metrics.get_cv_metrics(block=True)
        self.assertEqual(result["status"], "measured")
        self.assertIsInstance(result["cv_accuracy"], float)
        self.assertGreater(result["cv_accuracy"], 0.5)
        self.assertLessEqual(result["cv_accuracy"], 1.0)
        self.assertEqual(result["folds"], 5)
        self.assertGreater(result["records"], 0)
        self.assertEqual(result["dataset"], "synthetic")

    def test_result_is_cached(self):
        first = ml_metrics.get_cv_metrics(block=True)
        second = ml_metrics.get_cv_metrics(block=False)
        self.assertEqual(first, second)

    def test_budget_defaults_are_consistent(self):
        self.assertEqual(DEFAULT_DAILY_AI_LIMIT, 200)
        self.assertEqual(AIUsageBudgetManager().daily_limit, 200)
        self.assertEqual(ai_budget_manager.daily_limit, 200)


class TestHealthPayload(unittest.TestCase):
    def test_health_reports_measured_accuracy_and_no_unused_databases(self):
        from fastapi.testclient import TestClient
        from backend.api import app

        ml_metrics.reset_cv_metrics_cache()
        ml_metrics.get_cv_metrics(block=True)

        client = TestClient(app)
        resp = client.get("/api/health")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertNotIn("mysql", body)
        self.assertNotIn("mongodb", body)
        self.assertEqual(body["ml_service"]["accuracy_status"], "measured")
        self.assertIsInstance(body["ml_service"]["accuracy"], float)
        self.assertTrue(body["dataset"]["synthetic"])


if __name__ == "__main__":
    unittest.main()
