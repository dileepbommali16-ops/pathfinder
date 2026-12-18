import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from backend.agent import judge_faq


class JudgeFaqPromptTests(unittest.TestCase):
    def test_faq_states_synthetic_data_and_validation(self):
        with patch.object(judge_faq, "get_cross_validation_status", return_value={"status": "pending"}):
            faq = judge_faq.build_judge_faq_prompt()
        self.assertIn("synthetic", faq.lower())
        self.assertIn("87.8% mean 5-fold stratified cross-validation accuracy", faq)
        self.assertIn("dataset-level baseline", faq)
        self.assertIn("NOT historical, real, or anonymized student records", faq)
        self.assertIn("at most 74% without a GitHub or LeetCode link", faq)
        self.assertNotIn("{ml_accuracy}", faq)

    def test_faq_comes_from_the_code_constant_not_a_runtime_file(self):
        self.assertFalse(hasattr(judge_faq, "JUDGE_FAQ_PATH"))
        self.assertIn("{ml_accuracy}", judge_faq.JUDGE_FAQ_TEMPLATE)
        with patch.object(judge_faq, "get_cross_validation_status", return_value={"status": "pending"}), patch(
            "pathlib.Path.read_text", side_effect=AssertionError("judge FAQ must not be read from a file")
        ), patch("builtins.open", side_effect=AssertionError("judge FAQ must not be read from a file")):
            faq = judge_faq.build_judge_faq_prompt()
        self.assertEqual(faq, judge_faq.JUDGE_FAQ_TEMPLATE.replace("{ml_accuracy}", "87.8%"))

    def test_faq_uses_live_cross_validation_accuracy_when_ready(self):
        with patch.object(
            judge_faq, "get_cross_validation_status", return_value={"status": "ready", "accuracy": 0.8812}
        ):
            self.assertEqual(judge_faq.current_ml_accuracy_label(), "88.1%")
        with patch.object(
            judge_faq, "get_cross_validation_status", return_value={"status": "ready", "accuracy": float("nan")}
        ):
            self.assertEqual(judge_faq.current_ml_accuracy_label(), judge_faq.FALLBACK_ML_ACCURACY)

    def test_every_backend_das_prompt_includes_the_faq(self):
        from backend.agent.live_proxy import get_das_system_instruction
        from backend.gemini_engine import load_system_instruction
        from backend import supabase_rag

        marker = "JUDGE / PROJECT FAQ"
        self.assertIn(marker, get_das_system_instruction("guest"))
        coach_prompt = load_system_instruction()
        self.assertIn(marker, coach_prompt)
        self.assertNotIn("{{JUDGE_FAQ}}", coach_prompt)
        long_matches = [{"content": "placement benchmark " * 40}] * 3
        with patch.object(supabase_rag, "semantic_search_rag", new=AsyncMock(return_value=long_matches)):
            rag_prompt = asyncio.run(supabase_rag.build_rag_system_prompt(query="how accurate is it"))
        self.assertIn(marker, rag_prompt)
        self.assertIn("synthetic", rag_prompt.lower())
        # Long RAG matches are trimmed instead of the website action tags at the end of the template.
        self.assertIn("UPDATE_PROFILE", rag_prompt)
        self.assertLessEqual(len(rag_prompt), (supabase_rag.MAX_SYSTEM_PROMPT_TOKENS - 100) * 4)


if __name__ == "__main__":
    unittest.main()
