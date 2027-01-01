"""A quota error on the primary live model must fall back to the second model."""

import asyncio
import unittest
from unittest.mock import patch

from google import genai

import backend.config.key_resolver as key_resolver
import backend.routers.voice_routes as voice_routes
from backend.agent.puck_voice import LIVE_MODEL_CANDIDATES

QUOTA_MESSAGE = "1011 None. You exceeded your current quota, please check your plan and billing details."


class VoiceQuotaFallbackTest(unittest.TestCase):
    def test_quota_on_primary_tries_fallback_model_without_benching_key(self):
        tried = []

        class _Failing:
            async def __aenter__(self):
                raise RuntimeError(QUOTA_MESSAGE)

            async def __aexit__(self, *args):
                return False

        def connect(model, config):
            tried.append(model)
            return _Failing()

        class _Client:
            def __init__(self, **kwargs):
                self.aio = type("Aio", (), {"live": type("Live", (), {"connect": staticmethod(connect)})})

        async def no_unary(text, keys):
            return None

        voice_routes._LIVE_TTS_COOLDOWN_UNTIL = 0.0
        voice_routes._LIVE_TTS_GEO_BLOCKED_UNTIL = 0.0
        voice_routes._LIVE_MODEL_UNAVAILABLE_UNTIL.clear()
        with patch.object(genai, "Client", _Client), \
             patch.object(key_resolver, "get_gemini_key_candidates", return_value=["key-a"]), \
             patch.object(key_resolver, "mark_gemini_key_rate_limited") as benched, \
             patch.object(voice_routes, "_synthesize_puck_via_38_unary_fallback", side_effect=no_unary):
            asyncio.run(voice_routes._synthesize_puck_via_38_live_unlocked("Quota fallback check"))
        voice_routes._LIVE_TTS_COOLDOWN_UNTIL = 0.0

        self.assertEqual(tried[:2], list(LIVE_MODEL_CANDIDATES[:2]))
        # The key is rested briefly only after the last model also hits quota, never for an hour.
        self.assertTrue(all(call.args[1] == 45.0 for call in benched.call_args_list))
