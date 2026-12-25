"""Guards against invented cohort numbers and hardcoded owner identity in prompts."""

import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd

from backend import data_service

DAS_PROMPT = Path(__file__).resolve().parents[1] / "agent" / "das_ai_system.txt"


class TestNoFabricatedDefaults(unittest.TestCase):
    def test_cohort_benchmark_is_none_without_dataset(self):
        with patch.object(data_service, "get_placement_df", return_value=pd.DataFrame()):
            self.assertIsNone(data_service.compute_cohort_benchmark(branch="CSE", cgpa=8.0))

    def test_cohort_benchmark_uses_dataset_values(self):
        frame = pd.DataFrame({"branch": ["CSE", "CSE"], "cgpa": [7.0, 9.0], "placed": [0, 1]})
        with patch.object(data_service, "get_placement_df", return_value=frame):
            result = data_service.compute_cohort_benchmark(branch="CSE", cgpa=8.0)
        self.assertEqual(result["branch_avg_cgpa"], 8.0)
        self.assertEqual(result["branch_placement_rate"], 50.0)
        self.assertEqual(result["percentile"], 50.0)

    def test_das_prompt_has_no_owner_email(self):
        self.assertNotIn("@gmail.com", DAS_PROMPT.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()


def test_evaluate_candidate_requires_cgpa():
    assert "error" in data_service.execute_data_tool("evaluate_candidate", {})
