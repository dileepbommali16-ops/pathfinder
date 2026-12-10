import unittest
from unittest.mock import patch

import pandas as pd

import backend.ml_metrics as ml_metrics


class TestMLMetrics(unittest.TestCase):
    def setUp(self):
        ml_metrics._CACHED_METRICS = None

    def tearDown(self):
        ml_metrics._CACHED_METRICS = None

    def test_computes_and_caches_stratified_cross_validation(self):
        rows = []
        for index in range(30):
            rows.append(
                {
                    "cgpa": 6.0 + (index % 10) * 0.3,
                    "backlogs": index % 2,
                    "internships": index % 3,
                    "communicationScore": 4.0 + (index % 6),
                    "codingScore": 4.0 + ((index * 2) % 6),
                    "placed": index % 2,
                }
            )
        frame = pd.DataFrame(rows)

        with patch.object(ml_metrics, "get_placement_df", return_value=frame) as get_df:
            first = ml_metrics.get_random_forest_validation_metrics()
            second = ml_metrics.get_random_forest_validation_metrics()

        self.assertEqual(first["status"], "validated")
        self.assertEqual(first["validation_method"], "5_fold_stratified_cross_validation")
        self.assertIsInstance(first["accuracy"], float)
        self.assertEqual(first, second)
        get_df.assert_called_once()

    def test_returns_unknown_instead_of_inventing_accuracy(self):
        incomplete = pd.DataFrame({"cgpa": [7.0, 8.0], "placed": [0, 1]})
        with patch.object(ml_metrics, "get_placement_df", return_value=incomplete):
            result = ml_metrics.get_random_forest_validation_metrics()

        self.assertEqual(result["status"], "unavailable")
        self.assertIsNone(result["accuracy"])
        self.assertIsNone(result["accuracy_percent"])


if __name__ == "__main__":
    unittest.main()
