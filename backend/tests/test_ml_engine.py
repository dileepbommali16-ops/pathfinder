import unittest
from unittest.mock import patch
from backend.models import StudentProfile
from backend.ml_engine import predict_placement, get_trained_model

class TestMLEngine(unittest.TestCase):
    def test_cross_validation_failure_is_retryable_and_success_is_cached(self):
        import numpy as np
        import pandas as pd
        import backend.ml_engine as ml

        previous_accuracy = ml._cached_cv_accuracy
        previous_attempt = ml._cv_last_attempt_at
        previous_status = dict(ml._cv_status)
        ml._cached_cv_accuracy = ml._CV_NOT_COMPUTED
        ml._cv_last_attempt_at = 0.0
        ml._cv_status = {"status": "pending", "accuracy": None, "error": None}
        dataset = pd.DataFrame({
            "cgpa": [6.0, 7.0, 8.0, 9.0, 6.5, 7.5, 8.5, 9.5, 6.2, 8.2],
            "backlogs": [0] * 10,
            "internships": [0, 1] * 5,
            "communicationScore": [5.0, 6.0, 7.0, 8.0, 5.5, 6.5, 7.5, 8.5, 6.0, 8.0],
            "codingScore": [5.0, 6.0, 7.0, 8.0, 5.5, 6.5, 7.5, 8.5, 6.0, 8.0],
            "placed": [0, 1] * 5,
        })
        try:
            with patch.object(ml, "get_placement_df", return_value=dataset), patch(
                "sklearn.model_selection.cross_val_score",
                side_effect=[RuntimeError("temporary benchmark failure"), np.array([0.8] * 5)],
            ):
                self.assertIsNone(ml.get_cross_validation_accuracy())
                self.assertEqual(ml.get_cross_validation_status()["status"], "unavailable")
                self.assertIs(ml._cached_cv_accuracy, ml._CV_NOT_COMPUTED)

                # Simulate retry backoff expiry without sleeping in the test.
                ml._cv_last_attempt_at = 0.0
                self.assertAlmostEqual(ml.get_cross_validation_accuracy(), 0.8)
                self.assertEqual(ml.get_cross_validation_status()["status"], "ready")
                self.assertAlmostEqual(ml.get_cross_validation_accuracy(), 0.8)
        finally:
            ml._cached_cv_accuracy = previous_accuracy
            ml._cv_last_attempt_at = previous_attempt
            ml._cv_status = previous_status

    def test_model_training_and_caching(self):
        model, features = get_trained_model()
        self.assertIsNotNone(model)
        self.assertEqual(len(features), 5)
        self.assertIn("cgpa", features)
        self.assertIn("coding_score", features)

    def test_predict_placement_high_caliber(self):
        verified_profile = StudentProfile(
            cgpa=9.2,
            branch="CSE",
            backlogs=0,
            internships=2,
            communication=9.0,
            coding=9.0,
            github_url="https://github.com/torvalds",
            leetcode_url="https://leetcode.com/u/demo",
        )
        verified_result = predict_placement(verified_profile)
        self.assertGreaterEqual(verified_result.chance, 76.0)
        self.assertEqual(verified_result.tone, "strong")
        self.assertIsNotNone(verified_result.label)

        unverified_profile = StudentProfile(
            cgpa=9.2,
            branch="CSE",
            backlogs=0,
            internships=2,
            communication=9.0,
            coding=9.0,
        )
        unverified_result = predict_placement(unverified_profile)
        self.assertLessEqual(unverified_result.chance, 74.0)
        self.assertEqual(unverified_result.tone, "steady")

    def test_predict_placement_at_risk(self):
        profile = StudentProfile(
            cgpa=5.5,
            branch="Mechanical",
            backlogs=3,
            internships=0,
            communication=4.0,
            coding=3.0
        )
        result = predict_placement(profile)
        self.assertLessEqual(result.chance, 60.0)
        self.assertIn(result.tone, ["focus", "steady"])

if __name__ == "__main__":
    unittest.main()
