import unittest
from unittest.mock import patch

from backend.routers.health_router import full_health_check


class TestHealthMetrics(unittest.TestCase):
    def test_health_uses_computed_validation_metadata(self):
        computed = {
            "accuracy": 0.8123,
            "accuracy_percent": 81.23,
            "validation_method": "5_fold_stratified_cross_validation",
            "dataset_type": "synthetic_placement_dataset",
            "dataset_records": 972,
            "folds": 5,
            "status": "validated",
        }
        with patch("backend.routers.health_router.get_random_forest_validation_metrics", return_value=computed):
            response = full_health_check()

        ml_service = response["ml_service"]
        self.assertEqual(ml_service["accuracy"], 0.8123)
        self.assertEqual(ml_service["accuracy_percent"], 81.23)
        self.assertEqual(ml_service["validation_method"], "5_fold_stratified_cross_validation")
        self.assertNotIn("mysql", response)
        self.assertNotIn("mongodb", response)


if __name__ == "__main__":
    unittest.main()
