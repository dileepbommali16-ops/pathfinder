import unittest
from backend.resume_auditor import _build_bullet_rewrites


class ResumeAuditorTests(unittest.TestCase):
    def test_bullet_rewrites_use_placeholder_when_no_projects_are_detected(self):
        rewrites = _build_bullet_rewrites([], toy_only=True, low="streamlit")

        self.assertEqual(len(rewrites), 1)
        self.assertEqual(rewrites[0].before, "[Paste one project line from your resume]")
        self.assertIn("[", rewrites[0].after)

    def test_bullet_rewrites_never_invent_numbers(self):
        rewrites = _build_bullet_rewrites(
            ["Movie Recommender using Streamlit"], toy_only=True, low="streamlit"
        )

        self.assertEqual(rewrites[0].before, "Movie Recommender using Streamlit")
        self.assertFalse(any(ch.isdigit() for ch in rewrites[0].after))


if __name__ == "__main__":
    unittest.main()
