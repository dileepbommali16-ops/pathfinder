"""
Phase 3 Cleanup, Refactor & Accessibility Regression Tests:
- Task 3.1: Unused dependencies removed from package.json and requirements.txt.
- Task 3.2: Dead backend symbols removed cleanly.
- Task 3.3: Unified `is_geo_blocked_error` helper in backend/reliability.py.
- Task 3.4: No raw print() calls left in backend/pdf_engine.py or backend/ml_engine.py.
- Task 3.7: SEO canonical/noscript/h1 added to client/index.html while keeping facecap.glb preload intact.
"""

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.reliability import is_geo_blocked_error  # noqa: E402


class TestPhase3Cleanup(unittest.TestCase):
    def test_3_1_unused_dependencies_removed(self):
        pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
        deps = set(pkg.get("dependencies", {}).keys()) | set(pkg.get("devDependencies", {}).keys())
        for removed in ("gsap", "autoprefixer", "postcss", "next-themes", "@radix-ui/react-tooltip"):
            self.assertNotIn(removed, deps)

        reqs = (ROOT / "requirements.txt").read_text(encoding="utf-8")
        self.assertNotIn("PyJWT", reqs)
        self.assertNotIn("\nsupabase", reqs)
        self.assertTrue((ROOT / "requirements-dev.txt").exists())

    def test_3_2_dead_backend_symbols_removed(self):
        import backend.cache as cache_mod
        import backend.reliability as rel_mod
        import backend.pdf_engine as pdf_mod

        self.assertFalse(hasattr(cache_mod, "cached"))
        self.assertFalse(hasattr(rel_mod, "retry_with_backoff"))
        self.assertFalse(hasattr(rel_mod, "oauth_circuit_breaker"))
        self.assertFalse(hasattr(pdf_mod, "generate_resume_pdf"))

    def test_3_3_unified_geo_block_detector(self):
        self.assertTrue(is_geo_blocked_error("User location is not supported for the API use."))
        self.assertTrue(is_geo_blocked_error("400 FAILED_PRECONDITION"))
        self.assertTrue(is_geo_blocked_error("WebSocket closed 1007: invalid location"))
        self.assertFalse(is_geo_blocked_error("429 RESOURCE_EXHAUSTED"))
        self.assertFalse(is_geo_blocked_error(""))

    def test_3_4_no_raw_print_in_pdf_or_ml_engine(self):
        for rel in ("backend/pdf_engine.py", "backend/ml_engine.py"):
            src = (ROOT / rel).read_text(encoding="utf-8")
            self.assertNotIn("print(", src)

    def test_3_7_index_html_seo_and_facecap_preload_preserved(self):
        html = (ROOT / "client" / "index.html").read_text(encoding="utf-8")
        self.assertIn('<link rel="canonical" href="https://pathfinderdas.me/" />', html)
        self.assertIn("<noscript>", html)
        self.assertIn('<link rel="preload" href="/models/facecap.glb" as="fetch" crossorigin="anonymous" />', html)
        self.assertNotIn("your-analytics-endpoint/umami", html)


if __name__ == "__main__":
    unittest.main()
