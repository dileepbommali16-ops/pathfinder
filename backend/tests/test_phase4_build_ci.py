"""Regression tests for Phase 4 build, test isolation, deploy, and CI hardening."""

import backend.tests  # noqa: F401

import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent.parent


class TestPhase4BuildAndDeploy(unittest.TestCase):
    def test_4_1_vite_config_hardened(self):
        vite_src = (ROOT / "vite.config.ts").read_text(encoding="utf-8")
        self.assertIn('allowedHosts: ["localhost", "127.0.0.1"]', vite_src)
        self.assertNotIn("allowedHosts: true", vite_src)
        self.assertNotIn("chunkSizeWarningLimit: 3000", vite_src)
        self.assertNotIn('Origin: "https://pathfinder-client-fzom.vercel.app"', vite_src)
        self.assertIn('norm.includes("/node_modules/react/")', vite_src)

    def test_4_2_vercel_csp_allows_wasm_for_3d_face_agent_without_unsafe_eval(self):
        vercel_cfg = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
        csp = ""
        for rule in vercel_cfg.get("headers", []):
            for header in rule.get("headers", []):
                if header.get("key") == "Content-Security-Policy":
                    csp = header.get("value", "")
        self.assertIn("'wasm-unsafe-eval'", csp)
        self.assertNotIn("'unsafe-eval'", csp)
        self.assertIn("connect-src 'self' blob: data:", csp)

    def test_4_3_tests_use_isolated_temp_database(self):
        from backend import database

        prod_db = (ROOT / "data" / "pathfinder_production.db").resolve()
        self.assertNotEqual(database.DB_PATH.resolve(), prod_db)

    def test_4_5_oauth_fails_fast_when_production_missing_jwt_secret(self):
        from backend.oauth import _signing_key, validate_production_jwt_secret

        with patch.dict(os.environ, {"ENVIRONMENT": "production", "JWT_SECRET": ""}, clear=False):
            with self.assertRaises(RuntimeError):
                validate_production_jwt_secret()
            with self.assertRaises(RuntimeError):
                _signing_key()

    def test_4_5_google_oauth_uses_userinfo_not_unverified_id_token(self):
        oauth_src = (ROOT / "backend" / "oauth.py").read_text(encoding="utf-8")
        self.assertNotIn('token_json.get("id_token")', oauth_src)
        self.assertIn("https://www.googleapis.com/oauth2/v3/userinfo", oauth_src)

    def test_4_5_dockerfile_and_render_cleaned(self):
        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertNotIn("build-essential", dockerfile)
        self.assertIn("ENV ENVIRONMENT=production", dockerfile)

        render_yaml = (ROOT / "render.yaml").read_text(encoding="utf-8")
        for unused in ("GEMINI_FALLBACK_MODEL", "GEMINI_VOICE_NAME", "UVICORN_TIMEOUT_KEEP_ALIVE"):
            self.assertNotIn(unused, render_yaml)
        for required in ("OWNER_EMAILS", "ADMIN_KEY", "TOKEN_ENCRYPTION_KEY"):
            self.assertIn(required, render_yaml)

    def test_4_6_ci_has_temp_db_ruff_pytest_and_secret_grep(self):
        ci_src = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("runner.temp", ci_src)
        self.assertIn("ruff check", ci_src)
        self.assertIn("pytest", ci_src)
        self.assertIn("AIza", ci_src)


if __name__ == "__main__":
    unittest.main()
