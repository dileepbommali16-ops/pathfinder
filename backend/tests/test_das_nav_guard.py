import inspect
import unittest

from backend.agent import live_proxy
from backend.agent.live_proxy import (
    DAS_RECONNECTING_MESSAGE,
    NAV_NOT_REQUESTED,
    extract_requested_slides,
    get_das_system_instruction,
    is_brief_summary_request,
    is_navigation_request,
    is_slide_changing_tool_call,
)


class BriefSummaryNotTourTests(unittest.TestCase):
    def test_brief_requests_do_not_start_tour(self) -> None:
        for ask in (
            "present the website in two lines",
            "give a full demo briefly",
            "explain everything in 3 sentences",
        ):
            with self.subTest(ask=ask):
                self.assertTrue(is_brief_summary_request(ask))
                self.assertEqual(extract_requested_slides(ask), [])

    def test_real_tour_requests_still_work(self) -> None:
        for ask in ("guided tour please", "explain all 6 slides", "walk through every slide briefly", "present the website"):
            with self.subTest(ask=ask):
                self.assertEqual(len(extract_requested_slides(ask)), 6)

    def test_specific_slide_with_brevity_still_navigates(self) -> None:
        self.assertEqual(extract_requested_slides("explain slide 4 briefly"), ["projects"])

    def test_prompt_has_top_priority_length_rule(self) -> None:
        prompt = get_das_system_instruction("guest")
        self.assertTrue(prompt.startswith("#00 USER-SET LENGTH OVERRIDES EVERYTHING"))
        self.assertIn("decline in one short sentence", prompt)
        self.assertNotIn("refuse general-world questions", prompt)


class NavigationGuardTests(unittest.TestCase):
    def test_navigation_intent_detection(self) -> None:
        self.assertTrue(is_navigation_request("open the resume lab"))
        self.assertTrue(is_navigation_request("go to slide 3"))
        self.assertTrue(is_navigation_request("give me a tour"))
        self.assertFalse(is_navigation_request("what is a binary tree?"))
        self.assertFalse(is_navigation_request("explain this website in two lines"))
        self.assertFalse(is_navigation_request(None))

    def test_slide_changing_tool_calls(self) -> None:
        self.assertTrue(is_slide_changing_tool_call("control_website", {"action": "guided_tour"}))
        self.assertTrue(is_slide_changing_tool_call("navigate_ui", {"action": "navigate", "route": "resume"}))
        self.assertTrue(is_slide_changing_tool_call("navigate_dashboard_tab", {"tabName": "resume"}))
        self.assertFalse(is_slide_changing_tool_call("control_website", {"action": "scroll", "direction": "down"}))
        self.assertFalse(is_slide_changing_tool_call("coding_studio_control", {"action": "open"}))

    def test_guard_is_wired_into_tool_execution(self) -> None:
        src = inspect.getsource(live_proxy.das_multimodal_live_ws)
        self.assertIn(
            "is_slide_changing_tool_call(fc_name, args) and not is_navigation_request(latest_user_utterance)",
            src,
        )
        self.assertEqual(NAV_NOT_REQUESTED, {"ok": False, "reason": "navigation not requested"})


class FriendlyErrorTests(unittest.TestCase):
    def test_raw_exception_text_is_not_sent_to_client(self) -> None:
        src = inspect.getsource(live_proxy.das_multimodal_live_ws)
        self.assertNotIn('"message": str(e)', src)
        self.assertIn('{"type": "error", "message": DAS_RECONNECTING_MESSAGE}', src)
        self.assertEqual(DAS_RECONNECTING_MESSAGE, "DAS is reconnecting, one moment…")


class FallbackBudgetTests(unittest.TestCase):
    def test_attempt_timeout_respects_budget(self) -> None:
        now = live_proxy.time.monotonic()
        self.assertEqual(live_proxy._fallback_attempt_timeout(now - 1.0, 4.5), 0.0)
        self.assertEqual(live_proxy._fallback_attempt_timeout(now + 60.0, 4.5), 4.5)
        self.assertLessEqual(live_proxy._FALLBACK_AUDIO_TIMEOUT_SEC, 6.0)


if __name__ == "__main__":
    unittest.main()
