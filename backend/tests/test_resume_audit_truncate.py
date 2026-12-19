import html
import unittest

from backend.resume_auditor import truncate_on_word


class TruncateOnWordTests(unittest.TestCase):
    def test_short_text_is_unchanged(self):
        self.assertEqual(truncate_on_word("Strong match", 95), "Strong match")

    def test_cuts_on_word_boundary_with_ellipsis(self):
        text = "Below cutoff because distributed systems depth and production metrics are missing entirely here"
        out = truncate_on_word(text, 40)
        self.assertTrue(out.endswith("\u2026"))
        self.assertLessEqual(len(out), 40)
        body = out[:-1]
        self.assertTrue(text.startswith(body))
        self.assertEqual(text[len(body)], " ")

    def test_escaping_after_truncation_never_splits_entities(self):
        text = "Needs AWS & Docker & Kubernetes & Redis & CI/CD & testing & monitoring & observability"
        escaped = html.escape(truncate_on_word(text, 30), quote=True)
        self.assertNotRegex(escaped, r"&(?!amp;|lt;|gt;|quot;|#x27;)")
        self.assertNotIn("&am\u2026", escaped)

    def test_handles_none_and_single_long_word(self):
        self.assertEqual(truncate_on_word(None, 10), "")
        out = truncate_on_word("x" * 50, 10)
        self.assertEqual(len(out), 10)
        self.assertTrue(out.endswith("\u2026"))


if __name__ == "__main__":
    unittest.main()
