import unittest

from backend.agent.slide_intents import SLIDE_NUMBER_MAP, extract_requested_slides


def _ids(*numbers):
    return [SLIDE_NUMBER_MAP[n] for n in numbers]


class ExtractRequestedSlidesTests(unittest.TestCase):
    def test_valid_requests(self):
        self.assertEqual(extract_requested_slides("slide 1"), _ids(1))
        self.assertEqual(extract_requested_slides("slides 2 and 4"), _ids(2, 4))
        self.assertEqual(extract_requested_slides("slides 6 to 4"), _ids(6, 5, 4))

    def test_mixed_request_keeps_spoken_order(self):
        self.assertEqual(extract_requested_slides("slide 5 and slides 1 to 3"), _ids(5, 1, 2, 3))

    def test_unsupported_numbers_are_not_partially_matched(self):
        self.assertEqual(extract_requested_slides("slide 12"), [])
        self.assertEqual(extract_requested_slides("slide 20"), [])
        self.assertEqual(extract_requested_slides("slides 4 and 12"), _ids(4))


if __name__ == "__main__":
    unittest.main()
