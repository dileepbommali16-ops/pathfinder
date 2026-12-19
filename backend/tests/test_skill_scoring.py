import unittest

from backend.ml_engine import _evaluate_senior_hiring_calibration


def _coding_score(skills):
    _, breakdown, _, _ = _evaluate_senior_hiring_calibration(
        cgpa=8.0,
        backlogs=0,
        internships=1,
        communication=7.0,
        coding=7.0,
        skills=skills,
    )
    return breakdown["coding"]


class SkillScoringTests(unittest.TestCase):
    def test_recognised_skill_raises_score(self):
        self.assertGreater(_coding_score(["python", "aws"]), _coding_score(["python"]))

    def test_alias_scores_same_as_canonical_name(self):
        self.assertEqual(_coding_score(["k8s"]), _coding_score(["kubernetes"]))

    def test_unrecognised_skill_adds_nothing(self):
        self.assertEqual(_coding_score(["html"]), _coding_score([]))


if __name__ == "__main__":
    unittest.main()
