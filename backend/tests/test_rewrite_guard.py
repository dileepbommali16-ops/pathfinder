import unittest

from backend.resume_auditor import _drop_invented_numbers, _tech_in

RESUME = (
    "Skills: Python, React, Express\n"
    "Processed 1000 transactions daily.\n"
    "Iris classifier in Streamlit."
)


def _keeps(before: str, after: str, resume: str = RESUME) -> bool:
    return bool(_drop_invented_numbers([{"before": before, "after": after}], resume))


class TechDetectionTests(unittest.TestCase):
    def test_framework_forms(self):
        self.assertIn("react", _tech_in("Built a ReactJS dashboard"))
        self.assertIn("react", _tech_in("Frontend in React.js."))
        self.assertNotIn("react", _tech_in("Loaded settings from react.json"))

    def test_react_in_context_and_lists(self):
        self.assertIn("react", _tech_in("UI built with React, Tailwind"))
        self.assertIn("react", _tech_in("Skills: Python, React, Express"))
        self.assertIn("express.js", _tech_in("Skills: Python, React, Express"))
        self.assertIn("react", _tech_in("React and Express"))
        self.assertNotIn("react", _tech_in("Services that react to changes"))

    def test_node_and_express_are_distinct(self):
        added = _tech_in("Built an API with Node.js and Express.js") - _tech_in("Built an API with Node.js")
        self.assertEqual(added, {"express.js"})
        self.assertEqual(_tech_in("nodejs"), {"node.js"})

    def test_aliases_share_one_name(self):
        self.assertEqual(_tech_in("sklearn"), _tech_in("scikit-learn"))

    def test_spark_needs_context(self):
        self.assertNotIn("spark", _tech_in("The talk sparked interest"))
        self.assertIn("spark", _tech_in("ETL on PySpark"))

    def test_used_with_spark_lambda_s3(self):
        self.assertIn("spark", _tech_in("Cleaned logs using Spark."))
        self.assertIn("lambda", _tech_in("Jobs run using Lambda and SQS"))
        self.assertIn("s3", _tech_in("Reports, 3, stored in S3."))
        self.assertNotIn("s3", _tech_in("Section 3, page 4"))


class RewriteGuardTests(unittest.TestCase):
    def test_keeps_grounded_rewrite_with_placeholders(self):
        self.assertTrue(_keeps("Iris classifier in Streamlit.", "Iris classifier in Streamlit for [N] students"))

    def test_drops_new_numbers(self):
        self.assertFalse(_keeps("Iris classifier in Streamlit", "Iris classifier with 95% accuracy"))

    def test_drops_new_tools(self):
        self.assertFalse(_keeps("Iris classifier in Streamlit", "Iris classifier served via FastAPI"))

    def test_allows_tools_already_in_resume(self):
        self.assertTrue(_keeps("Iris classifier in Streamlit", "Iris classifier in Streamlit with a React UI"))

    def test_drops_ungrounded_or_truncated_before(self):
        self.assertFalse(_keeps("Built a chat app", "Built a chat app for [N] users"))
        self.assertFalse(_keeps("Processed 100", "Processed 100"))
        self.assertTrue(_keeps("Processed 1000 transactions daily.", "Processed 1000 transactions daily for [N] clients"))

    def test_tool_names_with_digits_are_not_new_numbers(self):
        resume = "Skills: Python, S3\nStored daily reports for the team"
        self.assertTrue(_keeps("Stored daily reports for the team", "Stored daily reports in S3 for the team", resume))

    def test_before_fragment_cannot_vouch_for_a_tool(self):
        resume = "Built a dashboard with react app screens"
        self.assertFalse(_keeps("dashboard", "dashboard served via FastAPI", resume))

    def test_empty_resume_keeps_nothing(self):
        self.assertFalse(_keeps("Iris classifier", "Iris classifier", resume=""))


if __name__ == "__main__":
    unittest.main()