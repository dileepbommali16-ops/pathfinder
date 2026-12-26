import backend.tests  # noqa: F401
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.api import app

class TestAPIEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from backend.database import init_database
        init_database()

    def setUp(self):
        self.client = TestClient(app)

    def test_health_check(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn(data.get("status"), ["healthy", "operational", "ok", "online"])
        ml_service = data["ml_service"]
        self.assertIn(ml_service["benchmark_status"], ["pending", "computing", "ready", "unavailable"])
        self.assertEqual(ml_service["accuracy"], ml_service["baseline_accuracy"])
        self.assertEqual(ml_service["accuracy_percent"], ml_service["baseline_accuracy_percent"])
        self.assertEqual(
            ml_service["accuracy_scope"],
            "dataset_level_random_forest_baseline_only_not_individual_readiness_or_hybrid_pipeline",
        )
        self.assertEqual(
            ml_service["validation_method"],
            "5_fold_stratified_cross_validation",
        )
        self.assertEqual(
            ml_service["dataset_type"],
            "972_record_synthetic_placement_dataset",
        )
        self.assertNotIn("mysql", data)
        self.assertNotIn("mongodb", data)

    def test_predict_endpoint(self):
        payload = {
            "cgpa": 8.5,
            "branch": "CSE",
            "backlogs": 0,
            "internships": 1,
            "communication": 8.0,
            "coding": 8.5
        }
        response = self.client.post("/api/predict", json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn("chance", data)
        self.assertIn("label", data)

    def test_cohort_endpoint(self):
        response = self.client.get("/api/cohort?year=2026&branch=CSE")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIsInstance(data, dict)
        self.assertGreater(data.get("total_records", 0), 0)
        self.assertIn("placement_rate", data)
        self.assertIn("avg_package", data)
        self.assertIsInstance(data.get("records"), list)

    def test_defense_evaluation_scores_zero_on_non_answer(self):
        payload = {
            "question_id": "def-1",
            "category": "Architecture",
            "question": "Why did you choose a decoupled REST architecture instead of a monolith?",
            "context": "Evaluates architectural trade-offs and network latency.",
            "key_concepts": ["service boundary", "network latency", "independent scaling"],
            "reference_answer": "Tailored architecture model answer.",
            "candidate_answer": "i dont know next question",
        }
        response = self.client.post("/api/ai/evaluate-defense", json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["score"], 0)
        self.assertEqual(data["strengths"], [])
        self.assertTrue(data["is_non_answer"])
        self.assertIn("Tailored architecture model answer.", data["model_answer"])

    def test_interview_evaluation_scores_zero_on_non_answer(self):
        payload = {
            "question_id": "rzp-1",
            "company": "Razorpay",
            "role": "Full Stack Engineer",
            "round_type": "Technical & Algorithms",
            "difficulty": "Hard",
            "question": "How do you prevent double-charging on webhook retries?",
            "context_hint": "Focus on idempotency and distributed locks.",
            "key_concepts": ["Idempotency Key", "Distributed Locking"],
            "ideal_keywords": ["idempotency", "redis lock", "atomic transaction"],
            "benchmark_answer": "Use idempotency keys and database unique constraints.",
            "candidate_answer": "i dont know next question",
        }
        response = self.client.post("/api/ai/evaluate-interview", json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["overall_score"], 0)
        self.assertEqual(data["technical_precision"], 0)
        self.assertEqual(data["matched_keywords"], [])
        self.assertTrue(data["is_non_answer"])

    def test_defense_evaluation_substantive_answer(self):
        payload = {
            "question_id": "def-2",
            "category": "Database & Scale",
            "question": "What happens if your application experiences a 10x spike in concurrent requests?",
            "context": "Tests connection pooling, read-replicas, caching with Redis, and indexing.",
            "key_concepts": ["connection pool", "read replica", "redis cache", "database index"],
            "reference_answer": "Tailored scaling model answer.",
            "candidate_answer": (
                "Under a 10x spike, the primary database connection pool saturates first, increasing tail latency. "
                "We mitigate this with PgBouncer connection pooling, caching hot read endpoints in Redis with 15ms p99 targets, "
                "and routing heavy reads to a read replica backed by composite database index tuning."
            ),
        }
        response = self.client.post("/api/ai/evaluate-defense", json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertFalse(data["is_non_answer"])
        self.assertGreater(data["score"], 50)
        self.assertTrue(len(data["strengths"]) > 0)

    def test_profile_persists_linkedin_url(self):
        test_email = "test-linkedin-persist@example.com"
        login_resp = self.client.post("/api/auth/login", json={"username": "Bommali Dileep", "email": test_email})
        self.assertEqual(login_resp.status_code, 200)
        token = login_resp.json()["token"]
        auth_headers = {"Authorization": f"Bearer {token}"}
        payload = {
            "email": test_email,
            "full_name": "Bommali Dileep",
            "branch": "CSE",
            "cgpa": 8.6,
            "linkedin_url": "https://linkedin.com/in/dileep-test",
            "coding_profiles": {
                "github": "https://github.com/dileep-test",
                "leetcode": "https://leetcode.com/dileep-test",
                "linkedin": "https://linkedin.com/in/dileep-test",
            },
        }
        post_resp = self.client.post("/api/profile", json=payload, headers=auth_headers)
        self.assertEqual(post_resp.status_code, 200)
        get_resp = self.client.get(f"/api/profile?email={test_email}", headers=auth_headers)
        self.assertEqual(get_resp.status_code, 200)
        saved = get_resp.json()
        self.assertEqual(saved.get("coding_profiles", {}).get("linkedin"), "https://linkedin.com/in/dileep-test")
        self.assertEqual(saved.get("linkedin_url"), "https://linkedin.com/in/dileep-test")
        # Unauthenticated lookup must never leak persisted profile PII
        anon_resp = self.client.get(f"/api/profile?email={test_email}")
        self.assertEqual(anon_resp.status_code, 200)
        self.assertNotEqual(anon_resp.json().get("linkedin_url"), "https://linkedin.com/in/dileep-test")

    def test_resume_audit_weak_streamlit_resume(self):
        weak_resume = (
            "Candidate Name\nB.Tech CSE Student\n"
            "Skills: Python, Pandas, Streamlit, HTML\n"
            "Projects:\n"
            "1. Iris Flower Classifier built a basic app using Streamlit.\n"
            "2. Movie Recommendation System mini-project in Streamlit.\n"
            "3. Handwritten Digit Classifier built in Streamlit dashboard.\n"
        )
        resp = self.client.post("/api/ai/resume", data={"resume_text": weak_resume})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertLess(data["score"], 50)
        self.assertTrue(len(data.get("improvements", [])) > 0)
        self.assertTrue(len(data.get("missing_skills", [])) > 0)
        self.assertTrue(len(data.get("recommended_certifications", [])) > 0)
        self.assertTrue(len(data.get("project_upgrade_plan", [])) > 0)
        self.assertTrue(len(data.get("rewritten_bullets", [])) > 0)
        self.assertTrue(len(data.get("ats_keywords", [])) > 0)
        self.assertTrue(len(data.get("formatting_tips", [])) > 0)
        companies = [c.get("company") for c in data.get("company_matches", [])]
        self.assertGreater(len(companies), 0)
        self.assertEqual(companies[0], "Deloitte")

    def test_resume_audit_pdf_export(self):
        audit_resp = self.client.post(
            "/api/ai/resume",
            data={
                "resume_text": "Python & SQL developer. Built 3 Streamlit mini-projects (<basic>).",
            },
        )
        self.assertEqual(audit_resp.status_code, 200)
        payload = audit_resp.json()
        pdf_resp = self.client.post("/api/export/resume-pdf", json=payload)
        self.assertEqual(pdf_resp.status_code, 200)
        self.assertIn("application/pdf", pdf_resp.headers.get("content-type", ""))
        self.assertTrue(pdf_resp.content.startswith(b"%PDF-"))

    def test_calibrated_predict_prevents_unverified_inflation(self):
        payload = {
            "cgpa": 7.8,
            "branch": "CSE",
            "backlogs": 0,
            "internships": 10,
            "communication": 9.0,
            "coding": 9.0,
            "github_url": "",
            "leetcode_url": "",
            "skills": [],
            "certifications": [],
        }
        response = self.client.post("/api/predict", json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertLess(data["chance"], 70)
        priorities_joined = " ".join(data.get("priorities", [])).lower()
        strengths_joined = " ".join(data.get("strengths", [])).lower()
        self.assertTrue(len(data.get("priorities", [])) > 0)
        self.assertNotIn("exceptional practical experience", strengths_joined)
        self.assertTrue("github" in priorities_joined or "unverified" in priorities_joined)

    def test_github_target_parser_and_endpoint_validation(self):
        from backend.routers.github_router import parse_github_target

        self.assertEqual(
            parse_github_target("https://github.com/dileepbommali/small-project"),
            ("repo", "dileepbommali", "small-project"),
        )
        self.assertEqual(
            parse_github_target("https://github.com/torvalds"),
            ("profile", "torvalds", None),
        )
        self.assertEqual(parse_github_target("@priyanka"), ("profile", "priyanka", None))

        bad_resp = self.client.post("/api/verify-github", json={"url_or_username": ""})
        self.assertEqual(bad_resp.status_code, 400)

    def test_madam_honorific_in_chat_and_persona(self):
        from backend.gemini_engine import prepare_chat_context
        from backend.agent.live_proxy import get_das_system_instruction

        sys_instruction, _, _, _, _ = prepare_chat_context(
            message="How do I improve my placement score?",
            page_context={"honorific": "Madam", "activeTab": "overview"},
        )
        self.assertIn("Madam", sys_instruction)
        self.assertNotIn("Address her as 'Boss'", sys_instruction)

        live_prompt = get_das_system_instruction("madam")
        self.assertIn("Madam", live_prompt)
        self.assertIn("STRICT PUCK VOICE PERSONA & NATURAL PACE LOCK", live_prompt)
        self.assertIn("ZERO SYCOPHANCY", live_prompt)
        self.assertIn("NEVER imitate a female voice", live_prompt)

    def test_vision_tool_camera_frame_schema_and_anti_sycophancy(self):
        from backend.agent.live_proxy import DAS_TOOLS
        from backend.gemini_engine import SYSTEM_INSTRUCTION

        tool_names = [fn.name for t in DAS_TOOLS for fn in (t.function_declarations or [])]
        self.assertNotIn("inspect_live_camera_frame", tool_names)
        self.assertIn("ZERO SYCOPHANCY", SYSTEM_INSTRUCTION)

    def test_strong_vs_weak_resume_audit_no_index_error(self):
        strong_resume = (
            "Dileep Bommali | dileep@example.com | github.com/dileep | linkedin.com/in/dileep\n"
            "EDUCATION: B.Tech CSE (Data Science), DR RVR NRI DEEMED TO BE UNIVERSITY, CGPA: 8.9/10\n"
            "SKILLS: Python, Java, C++, FastAPI, React, TypeScript, PostgreSQL, Docker, AWS, CI/CD, PyTest, Git, System Design, DSA\n"
            "EXPERIENCE: SDE Intern — Accomplished 42% latency reduction as measured by p95 Prometheus metrics by engineering Redis caching & async FastAPI microservices handling 2,400 RPS.\n"
            "PROJECTS: Pathfinder 2.0 — Built full-stack AI placement intelligence platform serving 972 records with 88% Random Forest accuracy, PostgreSQL, Docker & GitHub Actions CI/CD.\n"
            "CERTIFICATIONS: AWS Certified Solutions Architect, Azure AZ-900"
        )
        r_strong = self.client.post("/api/ai/resume", data={"resume_text": strong_resume})
        self.assertEqual(r_strong.status_code, 200, r_strong.text)
        r_weak = self.client.post("/api/ai/resume", data={"resume_text": "Name: Student. Know basic C."})
        self.assertEqual(r_weak.status_code, 200, r_weak.text)
        self.assertGreater(r_strong.json()["score"], r_weak.json()["score"] + 25)

    def test_no_puck_exposed_in_agent_status(self):
        resp = self.client.get("/agent/status")
        self.assertEqual(resp.status_code, 200)
        body = resp.text.lower()
        self.assertNotIn("puck", body)
        self.assertIn("das neural", body)

    def test_skill_gap_returns_named_skills(self):
        resp = self.client.post("/api/skill-gap", json={"cgpa": 7.8, "coding": 7, "communication": 7, "internships": 1, "backlogs": 0, "skills": ["Python"], "target_role": "SDE"})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        gaps = data.get("gap_analysis") or []
        self.assertGreater(len(gaps), 0)
        for gap in gaps:
            self.assertTrue((gap.get("skill") or "").strip(), f"Empty skill in gap item: {gap}")
            self.assertGreater(float(gap.get("placement_rate", 0)), 0)
            self.assertTrue((gap.get("recommendation") or "").strip())

    def test_relogin_deterministic_user_id_and_db_auto_close(self):
        from backend.database import get_db_connection

        # SQLite connection must close automatically when leaving `with` block
        conn = get_db_connection()
        with conn as db:
            db.execute("SELECT 1").fetchone()
        import sqlite3
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

        # Returning user on the same device gets identical user_id so saving profile never 403s
        email = "relogin.student@example.com"
        device = "dev_relogin_0123456789abcdef"
        with patch("backend.database.cloud_get_profile_by_identifier") as mock_cloud_lookup:
            r1 = self.client.post("/api/auth/login", json={"username": "Student Test", "email": email, "device_key": device})
            mock_cloud_lookup.assert_not_called()
        self.assertEqual(r1.status_code, 200)
        d1 = r1.json()
        p1 = self.client.post(
            "/api/profile",
            headers={"Authorization": f"Bearer {d1['token']}"},
            json={"email": email, "full_name": "Student Test", "branch": "AIML", "cgpa": 8.4, "skills": ["Python", "Docker"]},
        )
        self.assertEqual(p1.status_code, 200)

        r2 = self.client.post("/api/auth/login", json={"username": "Student Test", "email": email, "device_key": device})
        self.assertEqual(r2.status_code, 200)
        d2 = r2.json()
        self.assertEqual(d1["user"]["user_id"], d2["user"]["user_id"])

        p2 = self.client.post(
            "/api/profile",
            headers={"Authorization": f"Bearer {d2['token']}"},
            json={
                "user_id": d1["user"]["user_id"],
                "email": email,
                "full_name": "Student Test",
                "branch": "CSE",
                "cgpa": 8.9,
                "skills": ["Python", "Docker", "Kubernetes"],
            },
        )
        self.assertEqual(p2.status_code, 200)
        self.assertEqual(p2.json()["cgpa"], 8.9)

    def test_passwordless_login_cannot_open_another_users_profile(self):
        email = "takeover.victim@example.com"
        victim = self.client.post(
            "/api/auth/login",
            json={"username": "Victim", "email": email, "device_key": "victim_device_key_0123456789"},
        ).json()
        vh = {"Authorization": f"Bearer {victim['token']}"}
        saved = self.client.post(
            "/api/profile", headers=vh,
            json={"email": email, "full_name": "Victim Secret Name", "branch": "CSE", "cgpa": 9.1},
        )
        self.assertEqual(saved.status_code, 200)

        # Same email from another browser (different or missing device key) = different empty account
        for body in (
            {"username": "Attacker", "email": email, "device_key": "attacker_device_key_987654321"},
            {"username": "Attacker", "email": email},
            {"username": "Someone Else", "email": "attacker@example.com"},
        ):
            attacker = self.client.post("/api/auth/login", json=body).json()
            self.assertNotEqual(attacker["user"]["user_id"], victim["user"]["user_id"])
            ah = {"Authorization": f"Bearer {attacker['token']}"}
            seen = self.client.get("/api/profile", headers=ah).json()
            self.assertNotEqual(seen.get("full_name"), "Victim Secret Name")
            self.client.delete("/api/profile", headers=ah)

        # Victim's profile survives the attacker's delete calls
        still = self.client.get("/api/profile", headers=vh).json()
        self.assertEqual(still.get("full_name"), "Victim Secret Name")

    def test_chat_ignores_client_owner_flag_and_owner_email(self):
        from fastapi import Request
        from backend.routers.ai_router import _bind_verified_owner
        from backend.gemini_engine import VERIFIED_OWNER_CTX_KEY
        from backend.oauth import create_signed_session_token

        def req(token=""):
            headers = [(b"authorization", f"Bearer {token}".encode())] if token else []
            return Request({"type": "http", "headers": headers})

        spoof = {"userEmail": "dileepbommali16@gmail.com", "honorific": "boss", VERIFIED_OWNER_CTX_KEY: True}
        self.assertNotIn(VERIFIED_OWNER_CTX_KEY, _bind_verified_owner(spoof, req()))
        stranger = create_signed_session_token("usr_x", "x", "someone@example.com", "google")
        self.assertNotIn(VERIFIED_OWNER_CTX_KEY, _bind_verified_owner(spoof, req(stranger)))
        import os
        with patch.dict(os.environ, {"OWNER_EMAILS": "dileepbommali16@gmail.com"}):
            owner = create_signed_session_token("usr_o", "Dileep", "dileepbommali16@gmail.com", "google")
            self.assertTrue(_bind_verified_owner({}, req(owner)).get(VERIFIED_OWNER_CTX_KEY))

    def test_sql_sandbox_memory_and_semicolons(self):
        import asyncio
        from backend.compiler_engine import execute_code_live
        big = asyncio.run(execute_code_live("sql", "SELECT length(randomblob(1000000000))"))
        self.assertFalse(big["success"])
        ok = asyncio.run(execute_code_live("sql", "CREATE TABLE t(x); INSERT INTO t VALUES('a;b'); SELECT x FROM t"))
        self.assertTrue(ok["success"])
        self.assertIn("a;b", ok["output"])

    def test_docx_zip_bomb_is_skipped(self):
        import io
        import zipfile
        from backend import pdf_engine
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("word/document.xml", b"<a>" + b"x" * (pdf_engine.MAX_DOCX_XML_BYTES + 10) + b"</a>")
        self.assertEqual(pdf_engine.extract_text_from_docx(buf.getvalue()), "")

    def test_anonymous_profile_post_is_not_stored(self):
        email = "anon.plant@example.com"
        r = self.client.post("/api/profile", json={"email": email, "full_name": "Planted Name", "branch": "CSE", "cgpa": 7.0})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user_id"], "usr_anonymous")
        from backend.database import get_user_profile_by_email
        self.assertIsNone(get_user_profile_by_email(email, include_cloud=False))

    def test_oauth_session_finds_profile_by_verified_email_only(self):
        from backend.oauth import create_signed_session_token
        from backend.database import save_user_profile
        email = "oauth.owner@example.com"
        save_user_profile("usr_legacy_oauth1", {"email": email, "full_name": "OAuth Person", "branch": "CSE", "cgpa": 8.0}, sync_cloud=False)
        # A guest (device-bound) row with the same email must never be picked up
        save_user_profile("usr_c_plantedrow000001", {"email": email, "full_name": "Planted", "branch": "CSE", "cgpa": 5.0}, sync_cloud=False)
        tok = create_signed_session_token("usr_legacy_oauth1", "oauthperson", email, "google")
        got = self.client.get("/api/profile", headers={"Authorization": f"Bearer {tok}"}).json()
        self.assertEqual(got.get("full_name"), "OAuth Person")

    def test_das_unrestricted_general_knowledge_prompt_and_fallback(self):
        from backend.agent.live_proxy import get_das_system_instruction
        from backend.gemini_engine import generate_smart_fallback_reply

        live_prompt = get_das_system_instruction("madam")
        self.assertIn("Vangaveeti Mohana Ranga", live_prompt)
        self.assertIn("STRICT ENTITY ACCURACY", live_prompt)
        self.assertNotIn("UNRESTRICTED GENERAL KNOWLEDGE", live_prompt)

        fallback_reply = generate_smart_fallback_reply(
            "who is vangaveeti mohana ranga?",
            active_tab="overview",
            page_context={"honorific": "Madam", "userEmail": "priyankabommali2@gmail.com"},
        )
        self.assertNotIn("strictly limited", fallback_reply.lower())
        self.assertNotIn("28 project blueprints", fallback_reply.lower())

    def test_rag_search_endpoint_returns_results(self):
        resp = self.client.post("/api/rag/search", json={"query": "CSE distributed cloud", "top_k": 3})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data.get("count"), 3)
        self.assertEqual(len(data.get("results", [])), 3)

    def test_supabase_cloud_hydration_and_health_status(self):
        from unittest.mock import patch
        from backend.database import get_user_profile_by_id, delete_user_profile

        fake_uid = "usr_cloud_hydrate_test"
        delete_user_profile(fake_uid)
        cloud_payload = {
            "user_id": fake_uid,
            "email": "cloud.hydrate@example.com",
            "full_name": "Cloud Student",
            "branch": "CSE",
            "cgpa": 9.2,
            "onboarding_completed": True,
        }
        with patch("backend.database.cloud_get_profile_by_id", return_value=cloud_payload) as mock_get:
            loaded = get_user_profile_by_id(fake_uid)
            self.assertIsNotNone(loaded)
            self.assertEqual(loaded["cgpa"], 9.2)
            mock_get.assert_called_once_with(fake_uid)
            # Second read hits local SQLite cache without repeating cloud query
            cached = get_user_profile_by_id(fake_uid)
            self.assertEqual(cached["cgpa"], 9.2)
            mock_get.assert_called_once()
        delete_user_profile(fake_uid)

        health = self.client.get("/api/health").json()
        self.assertIn("database_cloud", health)
        self.assertEqual(health["database_cloud"]["engine"], "supabase_postgres_pgvector")

    def test_puck_voice_lock_and_camel_case_speech_config(self):
        from backend.agent.puck_voice import (
            FALLBACK_LIVE_MODEL,
            LIVE_MODEL,
            LIVE_MODEL_CANDIDATES,
            create_gemini_live_config,
        )
        from backend.agent.live_proxy import get_das_system_instruction
        from google import genai
        from google.genai import _live_converters

        self.assertEqual(LIVE_MODEL, "gemini-4-live")
        self.assertEqual(FALLBACK_LIVE_MODEL, "gemini-3.8-live")
        self.assertEqual(LIVE_MODEL_CANDIDATES, ("gemini-4-live", "gemini-3.8-live"))
        self.assertIn("STRICT PUCK VOICE PERSONA & NATURAL PACE LOCK", get_das_system_instruction("boss"))

        client = genai.Client(api_key="test_key", http_options={"api_version": "v1beta"})
        cfg = create_gemini_live_config("Test prompt", [])
        parent = {}
        _live_converters._LiveConnectConfig_to_mldev(client._api_client, cfg.model_dump(exclude_none=True), parent)
        speech_cfg = parent.get("setup", {}).get("generationConfig", {}).get("speechConfig", {})
        self.assertEqual(
            speech_cfg,
            {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Puck"}}},
        )

        import inspect
        import backend.routers.voice_routes as vr

        vr_src = inspect.getsource(vr)
        self.assertNotIn("gemini-2.5-flash-preview-tts", vr_src)
        self.assertIn("LIVE_MODEL_CANDIDATES", vr_src)
        self.assertIn("gemini-4-live", vr_src)
        self.assertIn("generation_complete", vr_src)
        self.assertIn("_TTS_INFLIGHT", vr_src)

    def test_voice_tts_dedups_inflight_concurrent_requests(self):
        import asyncio
        from unittest.mock import AsyncMock, patch
        import backend.routers.voice_routes as vr

        calls = 0

        async def fake_synth(text: str):
            nonlocal calls
            calls += 1
            await asyncio.sleep(0.05)
            return {"pcm_base64": "AAAA", "sample_rate": 24000, "voice": "Puck"}

        vr._TTS_PCM_CACHE.clear()
        vr._TTS_INFLIGHT.clear()

        async def _run_concurrent():
            with patch.object(vr, "_synthesize_puck_via_38_live_unlocked", side_effect=fake_synth):
                return await asyncio.gather(
                    vr.voice_tts({"text": "Idempotency concurrent test", "voice": "Puck"}, None),
                    vr.voice_tts({"text": "Idempotency concurrent test", "voice": "Puck"}, None),
                )

        r1, r2 = asyncio.run(_run_concurrent())
        self.assertEqual(calls, 1)
        self.assertEqual(r1["status"], "ok")
        self.assertEqual(r2["status"], "ok")
        self.assertEqual(r1["pcm_base64"], "AAAA")
        self.assertEqual(r2["pcm_base64"], "AAAA")

    def test_wav_riff_parser_strips_trailing_c2pa_and_guest_ws_lock(self):
        import struct
        import backend.routers.voice_routes as vr
        from backend.agent.live_proxy import get_das_system_instruction

        pcm_payload = b"\x10\x00\x20\x00" * 120  # 480 bytes clean 16-bit PCM
        c2pa_payload = b"SynthID C2PA BUZZ DATA" * 10
        fmt_body = struct.pack("<HHIIHH", 1, 1, 24000, 48000, 2, 16)
        fmt_chunk = b"fmt " + struct.pack("<I", len(fmt_body)) + fmt_body
        data_chunk = b"data" + struct.pack("<I", len(pcm_payload)) + pcm_payload
        c2pa_chunk = b"C2PA" + struct.pack("<I", len(c2pa_payload)) + c2pa_payload
        riff_body = b"WAVE" + fmt_chunk + data_chunk + c2pa_chunk
        wav_with_c2pa = b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body

        stripped, sr = vr._strip_wav_header_if_present(wav_with_c2pa)
        self.assertEqual(sr, 24000)
        self.assertEqual(stripped, pcm_payload)
        self.assertNotIn(b"C2PA", stripped)
        self.assertNotIn(b"SynthID", stripped)

        guest_prompt = get_das_system_instruction("guest")
        self.assertIn("May I know your name?", guest_prompt)
        self.assertIn("NEVER call them 'Boss'", guest_prompt)

        named_guest_prompt = get_das_system_instruction("guest", guest_name="Deepika")
        self.assertIn("Deepika", named_guest_prompt)
        self.assertIn("NEVER ask for their name again", named_guest_prompt)

    def test_on_demand_multiuser_live_proxy_and_wav_fallback(self):
        import inspect
        import backend.agent.live_proxy as lp

        wav = lp._pcm16_to_wav_bytes(b"\x01\x02" * 160, sample_rate=16000)
        self.assertEqual(wav[:4], b"RIFF")
        self.assertEqual(wav[8:12], b"WAVE")
        self.assertEqual(int.from_bytes(wav[24:28], "little"), 16000)
        self.assertEqual(len(wav), 44 + 320)

        lp_src = inspect.getsource(lp.das_multimodal_live_ws)
        self.assertIn("ensure_live_session", lp_src)
        self.assertIn("_deliver_fallback_audio_turn", lp_src)
        self.assertIn("generation_complete", lp_src)
        self.assertIn("idle_reaper_loop", lp_src)
        # Immediate ONLINE status must be sent before opening an upstream Live connection
        self.assertLess(lp_src.find('"status": "connected"'), lp_src.find("client.aio.live.connect"))

    def test_compiler_engine_zero_local_subprocess_and_sqlite_authorizer(self):
        import asyncio
        import inspect
        from unittest.mock import AsyncMock, MagicMock, patch
        import backend.compiler_engine as ce

        src = inspect.getsource(ce)
        self.assertNotIn("subprocess", src)

        oversized = asyncio.run(ce.execute_code_live("python", "a" * 70000))
        self.assertFalse(oversized["success"])
        self.assertEqual(oversized["engine"], "security-guard")

        attach_res = asyncio.run(ce.execute_code_live("sql", "ATTACH DATABASE 'pathfinder.db' AS stolen;"))
        self.assertFalse(attach_res["success"])
        self.assertIn("not authorized", attach_res["output"].lower())

        good_sql = asyncio.run(
            ce.execute_code_live(
                "sql",
                "CREATE TABLE t(x INT); INSERT INTO t VALUES (42); SELECT x FROM t;",
            )
        )
        self.assertTrue(good_sql["success"])
        self.assertIn("42", good_sql["output"])

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {
            "code": 0,
            "stdout": [{"text": "sandboxed-only-ok"}],
            "stderr": [],
            "buildResult": {"stderr": []},
        }
        mock_post = AsyncMock(return_value=mock_resp)
        with patch("httpx.AsyncClient.post", mock_post):
            py_res = asyncio.run(ce.execute_code_live("python", "import os; print(os.environ)"))
        self.assertTrue(py_res["success"])
        self.assertEqual(py_res["engine"], "godbolt-python311")
        self.assertIn("sandboxed-only-ok", py_res["output"])
        mock_post.assert_called_once()

    def test_online_compiler_coding_studio_tool_declarations(self):
        from backend.agent.live_proxy import DAS_TOOLS

        fn_map = {fn.name: fn for t in DAS_TOOLS for fn in (t.function_declarations or [])}
        self.assertIn("coding_studio_control", fn_map)
        self.assertIn("write_and_compile_code", fn_map)

        for removed_tool in (
            "gmail_workspace_control",
            "whatsapp_message_control",
            "chrome_browser_control",
            "programiz_compiler",
            "vscode_control",
            "run_google_automation",
        ):
            self.assertNotIn(removed_tool, fn_map)

        code_desc = fn_map["coding_studio_control"].parameters.properties["action"].description
        for act in ("open", "switch_language", "write_code", "read_code", "delete_code", "run_code", "stop_code", "get_output", "close"):
            self.assertIn(act, code_desc)

        self.assertIn("update_student_profile", fn_map)
        upd_props = fn_map["update_student_profile"].parameters.properties
        self.assertIn("field", upd_props)
        self.assertIn("value", upd_props)

    def test_compiler_routing_all_11_languages_and_rust_no_O2(self):
        import asyncio
        from unittest.mock import AsyncMock, MagicMock, patch
        import backend.compiler_engine as ce

        self.assertEqual(ce.GODBOLT_COMPILERS["javascript"], ("v8113", "javascript"))
        self.assertEqual(ce.GODBOLT_COMPILERS["rust"], ("r1840", "rust"))
        self.assertEqual(ce.GODBOLT_COMPILERS["csharp"], ("dotnet80csharpcoreclr", "csharp"))
        self.assertNotIn("go", ce.GODBOLT_COMPILERS)
        self.assertNotIn("typescript", ce.GODBOLT_COMPILERS)
        self.assertNotIn("php", ce.GODBOLT_COMPILERS)
        self.assertEqual(ce.JUDGE0_LANGUAGE_IDS["php"], 68)
        self.assertEqual(ce.JUDGE0_LANGUAGE_IDS["go"], 60)
        self.assertEqual(ce.JUDGE0_LANGUAGE_IDS["typescript"], 74)

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {
            "code": 0,
            "stdout": [{"text": "OK_RUST"}],
            "stderr": [],
            "buildResult": {"stderr": []},
        }
        mock_post = AsyncMock(return_value=mock_resp)
        with patch("httpx.AsyncClient.post", mock_post):
            rust_res = asyncio.run(ce.execute_code_live("rust", 'fn main(){println!("OK_RUST");}'))
        self.assertTrue(rust_res["success"])
        self.assertEqual(rust_res["engine"], "godbolt-r1840")
        sent_payload = mock_post.call_args.kwargs["json"]
        self.assertEqual(sent_payload["options"]["userArguments"], "")

    def test_voice_tts_skips_unary_when_429_and_falls_back_to_live_puck(self):
        import asyncio
        import time
        from unittest.mock import patch
        import backend.routers.voice_routes as vr

        class QuotaErr(Exception):
            pass

        vr._TTS_PCM_CACHE.clear()
        vr._TTS_INFLIGHT.clear()
        vr._UNARY_TTS_COOLDOWN_UNTIL = 0.0
        vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0

        async def fail_unary_429(text: str, keys: list):
            vr._UNARY_TTS_COOLDOWN_UNTIL = time.monotonic() + 1800.0
            return None

        live_calls = 0

        async def fake_live(text: str):
            nonlocal live_calls
            live_calls += 1
            return {"pcm_base64": "BBBB", "sample_rate": 24000, "voice": "Puck"}

        async def _run():
            with patch.object(vr, "_synthesize_puck_via_38_unary_fallback", side_effect=fail_unary_429), \
                 patch.object(vr, "_synthesize_puck_via_38_live_unlocked", side_effect=fake_live):
                return await vr.synthesize_puck_pcm("Fallback test utterance", prefer_unary=True)

        res = asyncio.run(_run())
        self.assertIsNotNone(res)
        self.assertEqual(res["pcm_base64"], "BBBB")
        self.assertEqual(live_calls, 1)
        vr._UNARY_TTS_COOLDOWN_UNTIL = 0.0

    def test_multi_key_rotation_and_cooldown_priority(self):
        import os
        from backend.config import key_resolver as kr

        kr.clear_gemini_key_cooldowns()
        try:
            with patch.dict(
                os.environ,
                {
                    "GEMINI_API_KEY": "AIzaPrimaryTestKey01",
                    "GEMINI_API_KEY_FALLBACK": "AIzaBackupTestKey02, AIzaBackupTestKey03",
                },
                clear=False,
            ):
                candidates = kr.get_gemini_key_candidates()
                self.assertIn("AIzaPrimaryTestKey01", candidates)
                self.assertIn("AIzaBackupTestKey02", candidates)
                self.assertIn("AIzaBackupTestKey03", candidates)
                self.assertEqual(candidates[:3], ["AIzaPrimaryTestKey01", "AIzaBackupTestKey02", "AIzaBackupTestKey03"])

                kr.mark_gemini_key_rate_limited("AIzaPrimaryTestKey01", 600.0)
                rotated = kr.get_gemini_key_candidates()
                self.assertEqual(rotated[0], "AIzaBackupTestKey02")
                self.assertEqual(kr.get_active_gemini_key(), "AIzaBackupTestKey02")
                self.assertEqual(rotated[-1], "AIzaPrimaryTestKey01")

                kr.clear_gemini_key_cooldowns()
                restored = kr.get_gemini_key_candidates()
                self.assertEqual(restored[0], "AIzaPrimaryTestKey01")
        finally:
            kr.clear_gemini_key_cooldowns()

    def test_health_reports_keys_count_without_secrets_and_supports_head(self):
        import os
        from unittest.mock import patch
        from backend.config import key_resolver as kr

        head_resp = self.client.head("/api/health")
        self.assertEqual(head_resp.status_code, 200)

        kr.clear_gemini_key_cooldowns()
        try:
            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaTestHealthCheckKey01"}, clear=False):
                get_resp = self.client.get("/api/health")
                self.assertEqual(get_resp.status_code, 200)
                data = get_resp.json()
                self.assertGreaterEqual(data.get("gemini", {}).get("keys_configured", 0), 1)
                serialized = get_resp.text
                self.assertNotIn("AIza", serialized)
                self.assertNotIn("AQ.", serialized)
        finally:
            kr.clear_gemini_key_cooldowns()

    def test_live_puck_tts_runs_at_zero_cooldown_and_rotates_on_429(self):
        import asyncio
        import os
        import struct
        from types import SimpleNamespace
        from google import genai
        from backend.config import key_resolver as kr
        import backend.routers.voice_routes as vr

        kr.clear_gemini_key_cooldowns()
        vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0
        vr._TTS_LIVE_SEM = None
        attempted_keys = []
        valid_pcm = struct.pack("<" + "h" * 2400, *([1500, -1500] * 1200))

        class _FakeSession:
            async def send_client_content(self, **kwargs):
                return None

            async def receive(self):
                part = SimpleNamespace(inline_data=SimpleNamespace(data=valid_pcm))
                sc = SimpleNamespace(
                    model_turn=SimpleNamespace(parts=[part]),
                    turn_complete=True,
                    generation_complete=True,
                )
                yield SimpleNamespace(server_content=sc)

        class _FakeConnectCM:
            def __init__(self, api_key: str):
                self._api_key = api_key

            async def __aenter__(self):
                if self._api_key == "AIzaFailKey1":
                    raise Exception("429 RESOURCE_EXHAUSTED")
                return _FakeSession()

            async def __aexit__(self, exc_type, exc, tb):
                return False

        def fake_genai_client(*, http_options=None, api_key=""):
            attempted_keys.append(api_key)
            return SimpleNamespace(
                aio=SimpleNamespace(
                    live=SimpleNamespace(connect=lambda model=None, config=None: _FakeConnectCM(api_key))
                )
            )

        try:
            with patch.dict(
                os.environ,
                {
                    "GEMINI_API_KEY": "AIzaFailKey1",
                    "GEMINI_API_KEY_FALLBACK": "AIzaGoodKey2",
                },
                clear=False,
            ), patch.object(genai, "Client", side_effect=fake_genai_client):
                res = asyncio.run(vr._synthesize_puck_via_38_live_unlocked("Rotation check"))
                self.assertIsNotNone(res)
                self.assertEqual(res.get("voice"), "Puck")
                self.assertTrue(bool(res.get("pcm_base64")))
                self.assertEqual(attempted_keys, ["AIzaFailKey1", "AIzaGoodKey2"])

                rotated = kr.get_gemini_key_candidates()
                self.assertIn("AIzaGoodKey2", rotated)
                self.assertIn("AIzaFailKey1", rotated)
                self.assertGreater(rotated.index("AIzaFailKey1"), rotated.index("AIzaGoodKey2"))
        finally:
            kr.clear_gemini_key_cooldowns()
            vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0
            vr._TTS_LIVE_SEM = None

    def test_live_puck_tts_falls_back_from_gemini4_to_38_live(self):
        import asyncio
        import os
        import struct
        from types import SimpleNamespace
        from google import genai
        from backend.config import key_resolver as kr
        import backend.routers.voice_routes as vr

        kr.clear_gemini_key_cooldowns()
        vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0
        vr._LIVE_TTS_GEO_BLOCKED_UNTIL = 0.0
        vr._TTS_LIVE_SEM = None
        attempted_models = []
        valid_pcm = struct.pack("<" + "h" * 2400, *([1400, -1400] * 1200))

        class _FakeSession:
            async def send_client_content(self, **kwargs):
                return None

            async def receive(self):
                part = SimpleNamespace(inline_data=SimpleNamespace(data=valid_pcm))
                sc = SimpleNamespace(
                    model_turn=SimpleNamespace(parts=[part]),
                    turn_complete=True,
                    generation_complete=True,
                )
                yield SimpleNamespace(server_content=sc)

        class _FakeConnectCM:
            def __init__(self, model_name: str):
                self._model_name = model_name

            async def __aenter__(self):
                attempted_models.append(self._model_name)
                if self._model_name == "gemini-4-live":
                    raise Exception("model gemini-4-live not found for API key")
                return _FakeSession()

            async def __aexit__(self, exc_type, exc, tb):
                return False

        def fake_genai_client(*, http_options=None, api_key=""):
            return SimpleNamespace(
                aio=SimpleNamespace(
                    live=SimpleNamespace(connect=lambda model=None, config=None: _FakeConnectCM(model))
                )
            )

        try:
            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaFallbackModelKey"}, clear=False), patch.object(
                genai, "Client", side_effect=fake_genai_client
            ):
                res = asyncio.run(vr._synthesize_puck_via_38_live_unlocked("Model fallback check"))
                self.assertIsNotNone(res)
                self.assertEqual(res.get("voice"), "Puck")
                self.assertEqual(res.get("model"), "gemini-3.8-live")
                self.assertEqual(attempted_models[:2], ["gemini-4-live", "gemini-3.8-live"])
        finally:
            kr.clear_gemini_key_cooldowns()
            vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0
            vr._TTS_LIVE_SEM = None

    def test_continuous_fallback_ws_handles_two_utterances_across_long_idle(self):
        import base64
        import os
        import struct
        import time
        from types import SimpleNamespace
        from google import genai
        import backend.agent.live_proxy as lp
        import backend.routers.voice_routes as vr

        ut1_pcm = struct.pack("<" + "h" * 4000, *([6666] * 4000))
        ut2_pcm = struct.pack("<" + "h" * 4000, *([7777] * 4000))
        idle_chunk = b"\x00" * 32000  # 1s of 16kHz mono PCM16 silence per frame
        valid_reply_pcm = base64.b64encode(struct.pack("<" + "h" * 2400, *([1200, -1200] * 1200))).decode("utf-8")

        def _fake_generate_content(*, model=None, contents=None, config=None):
            wav_bytes = b""
            for item in contents or []:
                for part in getattr(item, "parts", None) or []:
                    inl = getattr(part, "inline_data", None)
                    if inl and getattr(inl, "data", None):
                        wav_bytes = inl.data
            if struct.pack("<h", 7777) in wav_bytes:
                return SimpleNamespace(text="Second utterance heard clearly.")
            if struct.pack("<h", 6666) in wav_bytes:
                return SimpleNamespace(text="First utterance heard clearly.")
            return SimpleNamespace(text="Only silence heard.")

        async def _fake_tts(text: str):
            return {"pcm_base64": valid_reply_pcm, "sample_rate": 24000, "voice": "Puck"}

        def _fake_client(*, http_options=None, api_key=""):
            return SimpleNamespace(models=SimpleNamespace(generate_content=_fake_generate_content))

        orig_live_geo = lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL
        orig_rest_geo = lp._GLOBAL_REST_GEO_BLOCKED_UNTIL
        try:
            # Force continuous REST/Puck fallback mode without upstream Live WS blocking.
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = time.monotonic() + 300.0
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = 0.0
            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaContinuousWsKey"}, clear=False), patch.object(
                genai, "Client", side_effect=_fake_client
            ), patch.object(vr, "synthesize_puck_pcm", side_effect=_fake_tts):
                with self.client.websocket_connect("/agent/ws?role=sir") as ws:
                    ready = ws.receive_json()
                    self.assertEqual(ready.get("status"), "connected")

                    # Utterance 1 + end marker
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut1_pcm).decode("utf-8")})
                    ws.send_json({"type": "audio_stream_end"})
                    u1_msgs = []
                    for _ in range(10):
                        msg = ws.receive_json()
                        u1_msgs.append(msg)
                        if msg.get("type") == "turn_complete":
                            break
                    self.assertTrue(any(m.get("type") == "transcript" and "First utterance" in m.get("text", "") for m in u1_msgs))
                    self.assertTrue(any(m.get("type") == "audio" and m.get("pcm_base64") for m in u1_msgs))
                    self.assertTrue(any(m.get("type") == "turn_complete" for m in u1_msgs))

                    # Simulate a >20s idle silence interval on the exact same open WebSocket
                    idle_b64 = base64.b64encode(idle_chunk).decode("utf-8")
                    for _ in range(23):
                        ws.send_json({"type": "audio", "pcm_base64": idle_b64})

                    # Utterance 2 + second end marker (no mic toggle or reconnect)
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut2_pcm).decode("utf-8")})
                    ws.send_json({"type": "audio_stream_end"})
                    u2_msgs = []
                    for _ in range(10):
                        msg = ws.receive_json()
                        u2_msgs.append(msg)
                        if msg.get("type") == "turn_complete":
                            break
                    self.assertTrue(
                        any(m.get("type") == "transcript" and "Second utterance" in m.get("text", "") for m in u2_msgs),
                        f"Expected Utterance 2 reply after >20s idle, got: {u2_msgs}",
                    )
                    self.assertTrue(any(m.get("type") == "audio" and m.get("pcm_base64") for m in u2_msgs))
                    self.assertTrue(any(m.get("type") == "turn_complete" for m in u2_msgs))
        finally:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = orig_live_geo
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = orig_rest_geo

    def test_text_dispatch_and_close_live_session_do_not_suppress_fallback_audio(self):
        import asyncio
        import base64
        import os
        import struct
        import time
        from types import SimpleNamespace
        from google import genai
        import backend.agent.live_proxy as lp
        import backend.routers.voice_routes as vr

        ut_pcm = struct.pack("<" + "h" * 4000, *([7200] * 4000))
        reply_pcm = base64.b64encode(struct.pack("<" + "h" * 2400, *([1300, -1300] * 1200))).decode("utf-8")
        audio_fallback_calls = []

        class _OverlappingTextLiveSession:
            def __init__(self):
                self._queue = asyncio.Queue()

            async def send_client_content(self, **kwargs):
                # Deliver text response chunk, then leave session idle so subsequent rescue/close happens
                sc = SimpleNamespace(
                    output_transcription=SimpleNamespace(text="Text answer "),
                    model_turn=SimpleNamespace(parts=[SimpleNamespace(inline_data=None, text="Text answer")]),
                    turn_complete=True,
                )
                await self._queue.put(SimpleNamespace(server_content=sc, tool_call=None, go_away=None))

            async def send_realtime_input(self, **kwargs):
                # Force transient send error on overlapping audio so fallback_audio_buf is populated
                if kwargs.get("audio") is not None:
                    raise RuntimeError("transient upstream audio failure during text overlap")
                return None

            async def receive(self):
                while True:
                    yield await self._queue.get()

        class _FakeConnectCM:
            async def __aenter__(self):
                return _OverlappingTextLiveSession()

            async def __aexit__(self, exc_type, exc, tb):
                return False

        def _fake_generate_content(*, model=None, contents=None, config=None):
            audio_fallback_calls.append(model)
            return SimpleNamespace(text="Captured audio processed cleanly after text.")

        async def _fake_tts(text: str):
            return {"pcm_base64": reply_pcm, "sample_rate": 24000, "voice": "Puck"}

        def _fake_client(*, http_options=None, api_key=""):
            return SimpleNamespace(
                aio=SimpleNamespace(live=SimpleNamespace(connect=lambda **kw: _FakeConnectCM())),
                models=SimpleNamespace(generate_content=_fake_generate_content),
            )

        orig_live_geo = lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL
        orig_rest_geo = lp._GLOBAL_REST_GEO_BLOCKED_UNTIL
        try:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = 0.0
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = 0.0
            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaOverlapKey"}, clear=False), patch.object(
                genai, "Client", side_effect=_fake_client
            ), patch.object(vr, "synthesize_puck_pcm", side_effect=_fake_tts):
                with self.client.websocket_connect("/agent/ws?role=sir") as ws:
                    ready = ws.receive_json()
                    self.assertEqual(ready.get("status"), "connected")

                    # Send text turn first; wait for Live text turn_complete
                    ws.send_json({"type": "text", "text": "hello text", "client_turn_id": 1})
                    t_msgs = []
                    for _ in range(10):
                        m = ws.receive_json()
                        t_msgs.append(m)
                        if m.get("type") == "turn_complete":
                            break
                    self.assertTrue(any(m.get("type") == "transcript" for m in t_msgs))
                    tc_text = [m for m in t_msgs if m.get("type") == "turn_complete"][0]
                    self.assertEqual(tc_text.get("client_turn_id"), 1)

                    # Send audio turn that falls back via transient error, closing upstream and buffering fallback_audio_buf
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut_pcm).decode("utf-8")})
                    ws.send_json({"type": "audio_stream_end"})
                    a_msgs = []
                    for _ in range(10):
                        m = ws.receive_json()
                        a_msgs.append(m)
                        if m.get("type") == "turn_complete":
                            break
                    tc_voice = [m for m in a_msgs if m.get("type") == "turn_complete"][0]
                    self.assertIsNone(tc_voice.get("client_turn_id"))
                    self.assertGreaterEqual(len(audio_fallback_calls), 1)
                    self.assertTrue(
                        any(m.get("type") == "transcript" and "Captured audio processed" in m.get("text", "") for m in a_msgs),
                        f"Expected captured audio fallback after text turn + close_live_session, got: {a_msgs}",
                    )
        finally:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = orig_live_geo
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = orig_rest_geo

    def test_fallback_audio_branch_respects_live_ownership_and_closes_upstream(self):
        import asyncio
        import base64
        import os
        import struct
        from types import SimpleNamespace
        from google import genai
        import backend.agent.live_proxy as lp
        import backend.routers.voice_routes as vr

        ut_pcm = struct.pack("<" + "h" * 4000, *([7500] * 4000))
        reply_pcm = base64.b64encode(struct.pack("<" + "h" * 2400, *([1100, -1100] * 1200))).decode("utf-8")

        def _run_scenario(live_responds_during_end_await: bool):
            rest_fallback_calls = []
            session_exit_count = {"count": 0}
            live_sess_holder = {"sess": None, "calls": 0}

            class _RaceSession:
                def __init__(self, fail_first_audio: bool):
                    self._queue = asyncio.Queue()
                    self._fail_first_audio = fail_first_audio
                    self._failed_once = False

                async def send_realtime_input(self, **kwargs):
                    if kwargs.get("audio") is not None:
                        if self._fail_first_audio and not self._failed_once:
                            self._failed_once = True
                            raise RuntimeError("transient chunk error")
                        return None
                    if kwargs.get("audio_stream_end") is True:
                        if live_responds_during_end_await:
                            part = SimpleNamespace(inline_data=SimpleNamespace(data=base64.b64decode(reply_pcm)), text=None)
                            sc = SimpleNamespace(
                                output_transcription=SimpleNamespace(text="Live won during await."),
                                model_turn=SimpleNamespace(parts=[part]),
                                turn_complete=True,
                            )
                            await self._queue.put(SimpleNamespace(server_content=sc, tool_call=None, go_away=None))
                            await asyncio.sleep(0.05)
                        else:
                            await asyncio.sleep(0.01)
                        return None

                async def receive(self):
                    while True:
                        item = await self._queue.get()
                        yield item

            class _FakeCM:
                async def __aenter__(self):
                    live_sess_holder["calls"] += 1
                    # Keep session reusable in Scenario A, or force fallback_audio_active via chunk 1 failure + session 2
                    sess = _RaceSession(fail_first_audio=(live_sess_holder["calls"] == 1))
                    live_sess_holder["sess"] = sess
                    return sess

                async def __aexit__(self, exc_type, exc, tb):
                    session_exit_count["count"] += 1
                    return False

            def _fake_generate_content(*, model=None, contents=None, config=None):
                rest_fallback_calls.append(model)
                return SimpleNamespace(text="REST fallback won cleanly.")

            async def _fake_tts(text: str):
                return {"pcm_base64": reply_pcm, "sample_rate": 24000, "voice": "Puck"}

            def _fake_client(*, http_options=None, api_key=""):
                return SimpleNamespace(
                    aio=SimpleNamespace(live=SimpleNamespace(connect=lambda **kw: _FakeCM())),
                    models=SimpleNamespace(generate_content=_fake_generate_content),
                )

            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaRaceKey"}, clear=False), patch.object(
                genai, "Client", side_effect=_fake_client
            ), patch.object(vr, "synthesize_puck_pcm", side_effect=_fake_tts):
                with self.client.websocket_connect("/agent/ws?role=sir") as ws:
                    ws.receive_json()  # connected
                    # Chunk 1 fails on session #1 -> fallback_audio_active = True and session #1 closes
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut_pcm).decode("utf-8")})
                    import time as _t
                    _t.sleep(0.05)
                    # Chunk 2 starts background warmup of session #2; wait until session #2 connects before Chunk 3
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut_pcm).decode("utf-8")})
                    deadline = _t.monotonic() + 1.0
                    while live_sess_holder["calls"] < 2 and _t.monotonic() < deadline:
                        _t.sleep(0.01)
                    _t.sleep(0.02)
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut_pcm).decode("utf-8")})
                    ws.send_json({"type": "audio_stream_end", "final": True})
                    msgs = []
                    for _ in range(12):
                        m = ws.receive_json()
                        msgs.append(m)
                        if m.get("type") == "turn_complete":
                            break
                    # The upstream session can close just after turn_complete is sent
                    deadline = _t.monotonic() + 2.0
                    while (
                        not live_responds_during_end_await
                        and session_exit_count["count"] < 2
                        and _t.monotonic() < deadline
                    ):
                        _t.sleep(0.01)
                    return msgs, rest_fallback_calls, session_exit_count["count"]

        orig_live_geo = lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL
        orig_rest_geo = lp._GLOBAL_REST_GEO_BLOCKED_UNTIL
        try:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = 0.0
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = 0.0

            # Scenario A: Live responds during audio_stream_end await -> keeps ownership, zero REST fallback, session #2 stays open
            msgs_a, rest_a, exits_a = _run_scenario(True)
            self.assertEqual(rest_a, [], f"REST fallback should NOT run when Live responded during await: {msgs_a}")
            self.assertTrue(any("Live won during await" in m.get("text", "") for m in msgs_a if m.get("type") == "transcript"))

            # Scenario B: Live stays silent during await -> fallback closes upstream session #2 cleanly and runs ONCE
            msgs_b, rest_b, exits_b = _run_scenario(False)
            self.assertGreaterEqual(len(rest_b), 1)
            self.assertGreaterEqual(exits_b, 2)
            self.assertTrue(any("REST fallback won cleanly" in m.get("text", "") for m in msgs_b if m.get("type") == "transcript"))
        finally:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = orig_live_geo
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = orig_rest_geo

    def test_interrupted_abandoned_text_and_tool_round_live_classification(self):
        import asyncio
        import base64
        import os
        import struct
        from types import SimpleNamespace
        from google import genai
        import backend.agent.live_proxy as lp
        import backend.routers.voice_routes as vr

        ut_pcm = struct.pack("<" + "h" * 4000, *([7400] * 4000))
        reply_pcm = base64.b64encode(struct.pack("<" + "h" * 2400, *([1000, -1000] * 1200))).decode("utf-8")
        rest_calls = []

        class _ProtocolOrderSession:
            def __init__(self):
                self._queue = asyncio.Queue()
                self._audio_seen = False

            async def send_client_content(self, **kwargs):
                # Emit upstream interrupted before any model output -> abandons pending text turn
                await self._queue.put(
                    SimpleNamespace(
                        server_content=SimpleNamespace(
                            interrupted=True,
                            output_transcription=None,
                            input_transcription=None,
                            model_turn=None,
                            turn_complete=False,
                        ),
                        tool_call=None,
                        go_away=None,
                    )
                )

            async def send_realtime_input(self, **kwargs):
                if kwargs.get("audio") is not None:
                    self._audio_seen = True
                elif kwargs.get("audio_stream_end") is True and self._audio_seen:
                    part = SimpleNamespace(inline_data=SimpleNamespace(data=base64.b64decode(reply_pcm)), text=None)
                    sc = SimpleNamespace(
                        output_transcription=SimpleNamespace(text="Voice turn responded cleanly."),
                        model_turn=SimpleNamespace(parts=[part]),
                        turn_complete=True,
                    )
                    await self._queue.put(SimpleNamespace(server_content=sc, tool_call=None, go_away=None))

            async def send_tool_response(self, **kwargs):
                return None

            async def receive(self):
                while True:
                    yield await self._queue.get()

        class _ToolFollowupSession:
            def __init__(self):
                self._queue = asyncio.Queue()
                self._tool_round = 0

            async def send_client_content(self, **kwargs):
                fc = SimpleNamespace(name="lookup_factual_info", id="tc_1", args={"query": "React"})
                await self._queue.put(
                    SimpleNamespace(
                        server_content=None,
                        tool_call=SimpleNamespace(function_calls=[fc]),
                        go_away=None,
                    )
                )

            async def send_tool_response(self, **kwargs):
                self._tool_round += 1
                if self._tool_round == 1:
                    fc2 = SimpleNamespace(name="lookup_factual_info", id="tc_2", args={"query": "TypeScript"})
                    await self._queue.put(
                        SimpleNamespace(
                            server_content=None,
                            tool_call=SimpleNamespace(function_calls=[fc2]),
                            go_away=None,
                        )
                    )
                else:
                    part = SimpleNamespace(inline_data=SimpleNamespace(data=base64.b64decode(reply_pcm)), text=None)
                    await self._queue.put(
                        SimpleNamespace(
                            server_content=SimpleNamespace(
                                output_transcription=SimpleNamespace(text="Tool answer finished."),
                                model_turn=SimpleNamespace(parts=[part]),
                                turn_complete=True,
                            ),
                            tool_call=None,
                            go_away=None,
                        )
                    )

            async def send_realtime_input(self, **kwargs):
                return None

            async def receive(self):
                while True:
                    yield await self._queue.get()

        def _fake_generate_content(*, model=None, contents=None, config=None):
            rest_calls.append(model)
            return SimpleNamespace(text="Unexpected REST fallback.")

        async def _fake_tts(text: str):
            return {"pcm_base64": reply_pcm, "sample_rate": 24000, "voice": "Puck"}

        orig_live_geo = lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL
        orig_rest_geo = lp._GLOBAL_REST_GEO_BLOCKED_UNTIL
        try:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = 0.0
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = 0.0

            # 1) Abandoned/interrupted text followed by voice turn -> voice turn recorded cleanly, zero REST resubmit
            class _CM1:
                async def __aenter__(self):
                    return _ProtocolOrderSession()

                async def __aexit__(self, exc_type, exc, tb):
                    return False

            def _fake_client_1(*, http_options=None, api_key=""):
                return SimpleNamespace(
                    aio=SimpleNamespace(live=SimpleNamespace(connect=lambda **kw: _CM1())),
                    models=SimpleNamespace(generate_content=_fake_generate_content),
                )

            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaProtoKey"}, clear=False), patch.object(
                genai, "Client", side_effect=_fake_client_1
            ), patch.object(vr, "synthesize_puck_pcm", side_effect=_fake_tts):
                with self.client.websocket_connect("/agent/ws?role=sir") as ws:
                    ws.receive_json()  # connected
                    ws.send_json({"type": "text", "text": "abandoned question", "client_turn_id": 1})
                    import time as _t
                    _t.sleep(0.05)
                    ws.send_json({"type": "audio", "pcm_base64": base64.b64encode(ut_pcm).decode("utf-8")})
                    ws.send_json({"type": "audio_stream_end", "final": True})
                    v_msgs = []
                    for _ in range(10):
                        m = ws.receive_json()
                        v_msgs.append(m)
                        if m.get("type") == "turn_complete":
                            break
                    self.assertTrue(any("Voice turn responded cleanly." in m.get("text", "") for m in v_msgs if m.get("type") == "transcript"))
                    v_tc = [m for m in v_msgs if m.get("type") == "turn_complete"][0]
                    self.assertIsNone(v_tc.get("client_turn_id"))
                    self.assertEqual(rest_calls, [])

            # 2) Multi-tool text turn -> current_turn_is_text honored even when gemini_turn_active is False, client_turn_id preserved on turn_complete
            class _CM2:
                async def __aenter__(self):
                    return _ToolFollowupSession()

                async def __aexit__(self, exc_type, exc, tb):
                    return False

            def _fake_client_2(*, http_options=None, api_key=""):
                return SimpleNamespace(
                    aio=SimpleNamespace(live=SimpleNamespace(connect=lambda **kw: _CM2())),
                    models=SimpleNamespace(generate_content=_fake_generate_content),
                )

            with patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaToolTextKey"}, clear=False), patch.object(
                genai, "Client", side_effect=_fake_client_2
            ), patch.object(vr, "synthesize_puck_pcm", side_effect=_fake_tts):
                with self.client.websocket_connect("/agent/ws?role=sir") as ws:
                    ws.receive_json()  # connected
                    ws.send_json({"type": "text", "text": "look up React and TypeScript", "client_turn_id": 7})
                    tool_msgs = []
                    for _ in range(12):
                        m = ws.receive_json()
                        tool_msgs.append(m)
                        if m.get("type") == "turn_complete":
                            break
                    t_tc = [m for m in tool_msgs if m.get("type") == "turn_complete"][0]
                    self.assertEqual(t_tc.get("client_turn_id"), 7)
        finally:
            lp._GLOBAL_LIVE_GEO_BLOCKED_UNTIL = orig_live_geo
            lp._GLOBAL_REST_GEO_BLOCKED_UNTIL = orig_rest_geo

    def test_coding_arena_zero_score_on_blank_and_caps_wrong_output(self):
        starter = (
            "def first_occurrence(arr, target):\n"
            "    # TODO: write solution\n"
            "    pass\n"
            "print(first_occurrence([10, 20, 20], 20))\n"
        )
        blank_payload = {
            "company": "Amazon",
            "role": "SDE-1",
            "title": "Binary Search First Occurrence",
            "question": "Find the first occurrence of target in a sorted array in O(log n) time.",
            "language": "python",
            "candidate_code": starter,
            "starter_code": starter,
            "viva_explanation": "",
            "compile_success": False,
            "compiler_output": "",
            "expected_output": "1",
            "output_matched": False,
            "expected_keywords": ["O(log n)", "O(1)"],
        }
        blank_resp = self.client.post("/api/ai/evaluate-coding-arena", json=blank_payload)
        self.assertEqual(blank_resp.status_code, 200, blank_resp.text)
        blank_data = blank_resp.json()
        self.assertEqual(blank_data["overall_score"], 0)
        self.assertEqual(blank_data["code_score"], 0)
        self.assertEqual(blank_data["viva_score"], 0)
        self.assertEqual(blank_data["decision"], "NO HIRE")

        wrong_payload = {
            "company": "Amazon",
            "role": "SDE-1",
            "title": "Binary Search First Occurrence",
            "question": "Find the first occurrence of target in a sorted array in O(log n) time.",
            "language": "python",
            "candidate_code": "def first_occurrence(arr, target):\n    return 99\nprint(first_occurrence([10, 20], 20))\n",
            "starter_code": starter,
            "viva_explanation": "We scan half the sorted array with binary search taking O(log n) time and O(1) space.",
            "compile_success": True,
            "compiler_output": "99",
            "expected_output": "1",
            "output_matched": False,
            "expected_keywords": ["O(log n)", "O(1)", "binary search"],
        }
        wrong_resp = self.client.post("/api/ai/evaluate-coding-arena", json=wrong_payload)
        self.assertEqual(wrong_resp.status_code, 200, wrong_resp.text)
        wrong_data = wrong_resp.json()
        self.assertLessEqual(wrong_data["code_score"], 40)
        self.assertNotIn(wrong_data["decision"], ("HIRE", "STRONG HIRE"))

    def test_normalize_tts_text_expands_big_o_and_collapses_repeats(self):
        from backend.routers.voice_routes import _normalize_tts_text

        norm = _normalize_tts_text("Explain O(log n) O(log n) with O(1) and O(n²).")
        self.assertIn("Big O of log n", norm)
        self.assertIn("Big O of 1", norm)
        self.assertIn("Big O of n squared", norm)
        self.assertEqual(norm.count("Big O of log n"), 1)

    def test_das_tools_keep_factual_lookup_and_compiler_without_external_tab_tools(self):
        from backend.agent.live_proxy import DAS_TOOLS

        declared = {
            fn.name
            for tool in DAS_TOOLS
            for fn in (tool.function_declarations or [])
        }
        self.assertIn("lookup_factual_info", declared)
        self.assertIn("coding_studio_control", declared)
        self.assertIn("write_and_compile_code", declared)
        self.assertIn("control_website", declared)
        self.assertIn("update_student_profile", declared)
        self.assertIn("return_to_dashboard", declared)
        self.assertNotIn("open_external_website", declared)
        self.assertNotIn("open_linkedin_profile", declared)

    def test_self_identity_query_with_hi_prefix(self):
        from backend.gemini_engine import chat_with_mentor
        from backend.models.schemas import StudentProfile

        boss_profile = StudentProfile(name="Bommali Dileep", branch="CSD", cgpa=8.5, coding_rating=8)
        boss_reply = chat_with_mentor(
            message="hi who i m",
            history=[],
            profile=boss_profile,
            active_tab="overview",
            page_context={"userEmail": "dileepbommali16@gmail.com", "honorific": "Boss"},
        )
        self.assertIn("Bommali Dileep", boss_reply)
        self.assertNotIn("What's up", boss_reply)

        guest_profile = StudentProfile(name="Guest", branch="CSE", cgpa=7.5, coding_rating=5)
        guest_reply = chat_with_mentor(
            message="hi who i m",
            history=[],
            profile=guest_profile,
            active_tab="overview",
            page_context={"userEmail": "guest@pathfinder.ai", "honorific": "Guest"},
        )
        self.assertIn("Guest session", guest_reply)

        remembered_reply = chat_with_mentor(
            message="hi",
            history=[
                {"role": "assistant", "content": "Hi! Welcome to Pathfinder! May I know your name?"},
                {"role": "user", "content": "I am Deepika"},
            ],
            profile=guest_profile,
            active_tab="overview",
            page_context={"userEmail": "guest@pathfinder.ai", "honorific": "Guest"},
        )
        self.assertIn("Deepika", remembered_reply)
        self.assertNotIn("know your name", remembered_reply.lower())

    def test_promote_gemini_key_and_zero_fake_anti_sycophancy_guards(self):
        import os
        import inspect
        from pathlib import Path
        from backend.config import key_resolver as kr
        from backend.agent.live_proxy import das_multimodal_live_ws, get_das_system_instruction
        from backend.gemini_engine import SYSTEM_INSTRUCTION
        from backend.site_knowledge import TABS_KNOWLEDGE

        kr.clear_gemini_key_cooldowns()
        try:
            with patch.dict(
                os.environ,
                {
                    "GEMINI_API_KEY": "AIzaFirstKey01",
                    "GEMINI_API_KEY_FALLBACK": "AIzaSecondKey02, AIzaThirdKey03",
                },
                clear=False,
            ):
                kr.promote_gemini_key("AIzaThirdKey03")
                promoted = kr.get_gemini_key_candidates()
                self.assertEqual(promoted[0], "AIzaThirdKey03")

                kr.clear_gemini_key_cooldowns()
                reset_order = kr.get_gemini_key_candidates()
                self.assertEqual(reset_order[0], "AIzaFirstKey01")
        finally:
            kr.clear_gemini_key_cooldowns()

        live_prompt = get_das_system_instruction("boss")
        self.assertIn("Peacock", live_prompt)
        self.assertIn("pigeon", live_prompt.lower())
        self.assertIn("ZERO-SYCOPHANCY", live_prompt)
        self.assertIn("Peacock", SYSTEM_INSTRUCTION)
        self.assertIn("pigeon", SYSTEM_INSTRUCTION.lower())

        prompt_txt = (
            Path(__file__).resolve().parents[1] / "prompts" / "career_coach_system.txt"
        ).read_text(encoding="utf-8")
        self.assertIn("Peacock", prompt_txt)
        self.assertIn("ZERO-SYCOPHANCY", prompt_txt)

        self.assertIn("interview", TABS_KNOWLEDGE)
        self.assertIn("progress", TABS_KNOWLEDGE)

        ws_src = inspect.getsource(das_multimodal_live_ws)
        self.assertIn("in_flight_tool_calls", ws_src)
        self.assertIn("_post_tool_watchdog", ws_src)

    def test_six_slide_ground_truth_and_multi_slide_tour_parser(self):
        from backend.agent.live_proxy import (
            extract_requested_slides,
            build_slide_walkthrough_prompt,
            get_das_system_instruction,
        )
        from backend.site_knowledge import TABS_KNOWLEDGE

        self.assertEqual(
            extract_requested_slides("now explain all 6 slides"),
            ["overview", "resume", "interview", "projects", "analytics", "progress"],
        )
        self.assertEqual(
            extract_requested_slides("now explain slides 4 and 5"),
            ["projects", "analytics"],
        )
        self.assertEqual(
            extract_requested_slides("explain slide four and slide five"),
            ["projects", "analytics"],
        )
        self.assertEqual(
            extract_requested_slides("walk through slides 2 to 4"),
            ["resume", "interview", "projects"],
        )
        self.assertEqual(extract_requested_slides("explain slide 4"), ["projects"])
        self.assertEqual(
            extract_requested_slides("go to slide 4 and explain in 2 lines"),
            ["projects"],
        )
        self.assertEqual(extract_requested_slides("what is 4 plus 5"), [])

        prompt_45 = build_slide_walkthrough_prompt(["projects", "analytics"], "now explain slides 4 and 5")
        self.assertIn("What-If & GitHub Proof", prompt_45)
        self.assertIn("Dataset & Roadmap", prompt_45)
        self.assertIn("NEVER say Slide 04 is Project Blueprints", prompt_45)

        for role in ("boss", "madam", "sir", "guest"):
            sys_prompt = get_das_system_instruction(role)
            self.assertIn("04 What-If & GitHub Proof", sys_prompt)
            self.assertIn("STRICT PUCK VOICE PERSONA & NATURAL PACE LOCK", sys_prompt)
            self.assertNotIn("ALL 7 active Pathfinder 2.0 slides", sys_prompt)

        self.assertIn("What-If & GitHub Proof", TABS_KNOWLEDGE["projects"]["title"])
        self.assertIn("Dataset & Roadmap", TABS_KNOWLEDGE["analytics"]["title"])

    def test_full_dom_tools_voice_turn_pipeline_and_zero_fake_fallbacks(self):
        import inspect
        from backend.agent.live_proxy import DAS_TOOLS, das_multimodal_live_ws, get_das_system_instruction
        from backend.agent import puck_voice
        from backend.gemini_engine import local_structured_fallback, ResumeFeedback, CohortInsight
        from backend.compiler_engine import GODBOLT_COMPILERS, PISTON_LANGS, JUDGE0_LANGUAGE_IDS

        decl_names = {
            fd.name
            for tool in DAS_TOOLS
            for fd in (getattr(tool, "function_declarations", None) or [])
        }
        for required_tool in (
            "control_website",
            "click_element",
            "list_clickables",
            "type_text",
            "scroll_page",
            "read_page",
            "navigate_dashboard_tab",
            "coding_studio_control",
            "update_student_profile",
        ):
            self.assertIn(required_tool, decl_names)

        pv_src = inspect.getsource(puck_voice.create_gemini_live_config)
        self.assertIn("silence_duration_ms=480", pv_src)

        ws_src = inspect.getsource(das_multimodal_live_ws)
        self.assertIn("len(pcm_coalesce_buf) >= 9600", ws_src)
        self.assertIn("in_flight_tool_calls > 0", ws_src)
        self.assertIn("SILENT ACTIVITY MONITOR UPDATE", ws_src)

        sys_p = get_das_system_instruction("boss")
        self.assertIn("LIVE PPT PRESENTER", sys_p)
        self.assertNotIn("guarantee 100% placement success", sys_p)
        self.assertNotIn("messy hair/lighting on camera", sys_p)

        from backend.agent.live_proxy import extract_requested_slides, build_slide_walkthrough_prompt
        self.assertEqual(
            extract_requested_slides("present the website like a ppt"),
            ["overview", "resume", "interview", "projects", "analytics", "progress"],
        )
        self.assertEqual(
            extract_requested_slides("demo ivvu"),
            ["overview", "resume", "interview", "projects", "analytics", "progress"],
        )
        self.assertIn("LIVE PPT PRESENTER MODE", build_slide_walkthrough_prompt(["overview", "resume"], "present slides 1 and 2"))

        rf_fb = local_structured_fallback(ResumeFeedback)
        self.assertEqual(rf_fb.score, 0)
        self.assertIn("Offline", rf_fb.recruiter_readiness_tier)
        ci_fb = local_structured_fallback(CohortInsight)
        self.assertNotIn("85%+", ci_fb.summary)

        self.assertIn("c#", GODBOLT_COMPILERS)
        self.assertIn("rs", GODBOLT_COMPILERS)
        self.assertIn("golang", PISTON_LANGS)
        self.assertIn("golang", JUDGE0_LANGUAGE_IDS)

    def test_geo_blocked_gemini_rest_routes_through_signed_vercel_relay(self):
        import os
        import io
        import json
        import hmac
        import hashlib
        import base64
        import urllib.error
        import backend.gemini_engine as ge

        prev_until = ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL
        ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL = 0.0
        try:
            with patch.dict(
                os.environ,
                {
                    "ENVIRONMENT": "production",
                    "JWT_SECRET": "unit-test-shared-secret",
                    "FRONTEND_URL": "https://pathfinderdas.me,https://pathfinder-client-fzom.vercel.app",
                    "EDGE_GEMINI_RELAY_URL": "",
                },
                clear=False,
            ):
                self.assertEqual(
                    ge._resolve_edge_gemini_relay_url(),
                    "https://pathfinder-client-fzom.vercel.app/api/edge-gemini",
                )

            seen_requests = []

            class _FakeResp:
                def __init__(self, payload: dict):
                    self._raw = json.dumps(payload).encode("utf-8")

                def read(self):
                    return self._raw

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

            def _fake_urlopen(req, timeout=5.0):
                seen_requests.append((req.full_url, dict(req.header_items()), req.data))
                if "generativelanguage.googleapis.com" in req.full_url:
                    raise urllib.error.HTTPError(
                        req.full_url,
                        400,
                        "Bad Request",
                        {},
                        io.BytesIO(b'{"error":{"message":"User location is not supported for the API use."}}'),
                    )
                headers_lower = {k.lower(): v for k, v in req.header_items()}
                ts = headers_lower["x-pf-relay-ts"]
                sig = headers_lower["x-pf-relay-sig"]
                raw_body = req.data.decode("utf-8")
                expected = base64.urlsafe_b64encode(
                    hmac.new(
                        b"unit-test-shared-secret",
                        f"edge-gemini.{ts}.{raw_body}".encode("utf-8"),
                        hashlib.sha256,
                    ).digest()
                ).rstrip(b"=").decode("ascii")
                self.assertEqual(sig, expected)
                return _FakeResp({"status": "ok", "text": '{"headline":"Live Relay OK"}', "model": "gemini-3.5-flash-lite"})

            with patch.dict(
                os.environ,
                {
                    "ENVIRONMENT": "production",
                    "JWT_SECRET": "unit-test-shared-secret",
                    "FRONTEND_URL": "https://pathfinder-client-fzom.vercel.app",
                    "EDGE_GEMINI_RELAY_URL": "",
                },
                clear=False,
            ), patch("urllib.request.urlopen", side_effect=_fake_urlopen):
                first = ge.call_gemini_rest(
                    model="gemini-3.5-flash-lite",
                    contents=[{"role": "user", "parts": [{"text": "hello"}]}],
                    sys_instruction="Return JSON",
                    api_key="test-key",
                    response_mime_type="application/json",
                )
                self.assertEqual(first, '{"headline":"Live Relay OK"}')
                self.assertEqual(len(seen_requests), 2)
                self.assertIn("edge-gemini", seen_requests[1][0])

                # Second call inside 600s fast-path skips blocked Google and calls relay directly
                second = ge.call_gemini_rest(
                    model="gemini-3.5-flash-lite",
                    contents=[{"role": "user", "parts": [{"text": "hello again"}]}],
                    sys_instruction="Return JSON",
                    api_key="test-key",
                )
                self.assertEqual(second, '{"headline":"Live Relay OK"}')
                self.assertEqual(len(seen_requests), 3)
                self.assertIn("edge-gemini", seen_requests[2][0])
        finally:
            ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL = prev_until

    def test_key_resolver_reads_gemini_api_key_4_and_profile_syncs_languages(self):
        import os
        from unittest.mock import patch
        from backend.config import key_resolver as kr
        from backend.models.schemas import StudentProfile

        kr.clear_gemini_key_cooldowns()
        try:
            with patch.dict(
                os.environ,
                {
                    "GEMINI_API_KEY": "test_key_one",
                    "GEMINI_API_KEY_2": "test_key_two",
                    "GEMINI_API_KEY_3": "test_key_three",
                    "GEMINI_API_KEY_4": "test_key_four",
                    "GEMINI_API_KEY_5": "test_key_five",
                },
                clear=False,
            ):
                keys = kr.get_gemini_key_candidates()
                self.assertIn("test_key_four", keys)
                self.assertIn("test_key_five", keys)
        finally:
            kr.clear_gemini_key_cooldowns()

        prof = StudentProfile.model_validate({"languages": ["Python", "TypeScript", "C++"]})
        self.assertEqual(prof.programming_languages, ["Python", "TypeScript", "C++"])

    def test_ats_score_zero_does_not_penalize_and_roadmap_returns_six_weeks(self):
        from backend.ml_engine import _evaluate_senior_hiring_calibration

        score_none, _, _, prios_none = _evaluate_senior_hiring_calibration(
            cgpa=8.1,
            backlogs=0,
            internships=1,
            communication=7.5,
            coding=7.5,
            projects_count=3,
            skills=["Python", "React", "SQL", "Docker"],
            github_url="https://github.com/dileepbommali16-ops",
            github_verified_score=80,
            ats_score=None,
        )
        score_zero, _, _, prios_zero = _evaluate_senior_hiring_calibration(
            cgpa=8.1,
            backlogs=0,
            internships=1,
            communication=7.5,
            coding=7.5,
            projects_count=3,
            skills=["Python", "React", "SQL", "Docker"],
            github_url="https://github.com/dileepbommali16-ops",
            github_verified_score=80,
            ats_score=0,
        )
        self.assertEqual(score_none, score_zero)
        self.assertFalse(any("scored 0/100" in p for p in prios_zero))

        from unittest.mock import patch
        from backend.models import Roadmap

        with patch(
            "backend.routers.ai_router.generate_structured_ai",
            return_value=Roadmap(
                headline="6-Week Plan",
                skill_gaps=["DSA", "System Design"],
                weekly_actions=["Week 1: Arrays", "Week 2: Trees", "Week 3: API", "Week 4: CS"],
            ),
        ):
            rm = self.client.post("/api/ai/roadmap", json={"branch": "CSE", "target_role": "SDE"})
            self.assertEqual(rm.status_code, 200, rm.text)
            self.assertEqual(len(rm.json()["weekly_actions"]), 6)

    def test_structured_ai_continues_to_next_relay_model_on_invalid_json_but_stops_on_relay_outage(self):
        import os
        import time
        from unittest.mock import patch
        from backend import gemini_engine as ge
        from backend.models import CohortInsight

        prev_until = ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL
        try:
            ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
            calls = []

            def fake_rest_invalid_then_valid(model, **_kwargs):
                calls.append(model)
                if len(calls) == 1:
                    return '{"headline": "missing required summary and actions"}'
                return '{"headline": "Recovered Model 2", "summary": "Valid schema.", "actions": ["Act 1"]}'

            with patch.dict(
                os.environ,
                {"ENVIRONMENT": "production", "JWT_SECRET": "unit-secret", "GEMINI_API_KEY": "test-key"},
                clear=False,
            ), patch.object(ge, "_refresh_candidate_models", return_value=["model-a", "model-b"]), patch.object(
                ge, "call_gemini_rest", side_effect=fake_rest_invalid_then_valid
            ), patch.object(ge, "get_gemini_client") as mock_sdk:
                res = ge.generate_structured_ai("prompt", CohortInsight)
                self.assertEqual(res.headline, "Recovered Model 2")
                self.assertEqual(calls, ["model-a", "model-b"])
                mock_sdk.return_value.models.generate_content.assert_not_called()

            outage_calls = []

            def fake_rest_outage(model, **_kwargs):
                outage_calls.append(model)
                raise RuntimeError("HTTP 503 relay busy")

            with patch.dict(
                os.environ,
                {"ENVIRONMENT": "production", "JWT_SECRET": "unit-secret", "GEMINI_API_KEY": "test-key"},
                clear=False,
            ), patch.object(ge, "_refresh_candidate_models", return_value=["model-a", "model-b"]), patch.object(
                ge, "call_gemini_rest", side_effect=fake_rest_outage
            ), patch.object(ge, "get_gemini_client") as mock_sdk:
                out_obj, out_model, out_err = ge.generate_strict_json_evaluation("prompt", CohortInsight, "sys")
                self.assertIsNone(out_obj)
                self.assertIsNone(out_model)
                self.assertIn("503", out_err or "")
                self.assertEqual(outage_calls, ["model-a"])
                mock_sdk.return_value.models.generate_content.assert_not_called()
        finally:
            ge._GEMINI_DIRECT_GEO_BLOCKED_UNTIL = prev_until

    def test_supabase_rag_rejects_legacy_digest_vectors_and_accepts_matching_version(self):
        import asyncio
        import os
        from unittest.mock import AsyncMock, MagicMock, patch
        from backend import supabase_rag as rag

        # 1. Corpus vectors carry explicit sha512-v1 version metadata
        corpus = rag.build_rag_corpus(include_all_individual_records=False)
        self.assertGreater(len(corpus), 0)
        self.assertTrue(
            all(doc.get("metadata", {}).get("embedding_version") == rag.EMBEDDING_ALGO for doc in corpus)
        )

        # 2. Legacy/unversioned (e.g. MD5) Supabase rows are rejected in favor of consistent in-memory sha512-v1 search
        legacy_resp = MagicMock()
        legacy_resp.status_code = 200
        legacy_resp.json.return_value = [
            {"id": "legacy_md5_row", "doc_type": "blueprint", "title": "Legacy MD5", "content": "stale", "metadata": {}, "similarity": 0.99}
        ]
        legacy_client = AsyncMock()
        legacy_client.__aenter__.return_value.post = AsyncMock(return_value=legacy_resp)

        with patch.dict(
            os.environ,
            {"SUPABASE_URL": "https://example.supabase.co", "SUPABASE_KEY": "test-key"},
            clear=False,
        ), patch("backend.supabase_rag.httpx.AsyncClient", return_value=legacy_client):
            fallback_res = asyncio.run(rag.semantic_search_rag("CSE placement benchmark Python", branch="CSE", top_k=3))
            self.assertGreater(len(fallback_res), 0)
            self.assertFalse(any(r.get("id") == "legacy_md5_row" for r in fallback_res))

        # 3. Version-matched sha512-v1 Supabase rows are accepted directly
        matched_resp = MagicMock()
        matched_resp.status_code = 200
        matched_resp.json.return_value = [
            {
                "id": "v1_row",
                "doc_type": "blueprint",
                "title": "Versioned Row",
                "content": "sha512-v1 content",
                "metadata": {"embedding_version": rag.EMBEDDING_ALGO},
                "similarity": 0.88,
            }
        ]
        matched_client = AsyncMock()
        matched_client.__aenter__.return_value.post = AsyncMock(return_value=matched_resp)

        with patch.dict(
            os.environ,
            {"SUPABASE_URL": "https://example.supabase.co", "SUPABASE_KEY": "test-key"},
            clear=False,
        ), patch("backend.supabase_rag.httpx.AsyncClient", return_value=matched_client):
            ok_res = asyncio.run(rag.semantic_search_rag("CSE placement benchmark Python", branch="CSE", top_k=3))
            self.assertEqual(len(ok_res), 1)
            self.assertEqual(ok_res[0]["id"], "v1_row")

    def test_voice_tts_long_narration_and_1008_credential_classification(self):
        import asyncio
        from types import SimpleNamespace
        from google import genai
        from backend.config import key_resolver as kr
        import backend.routers.voice_routes as vr

        pcm_chunk = b"\x80\x05" * 12000  # 12000 samples (peak > 200, >= 4800 bytes)
        vr._TTS_PCM_CACHE.clear()
        vr._TTS_INFLIGHT.clear()
        vr._LIVE_TTS_COOLDOWN_UNTIL = 0.0
        vr._LIVE_TTS_GEO_BLOCKED_UNTIL = 0.0
        vr._LIVE_MODEL_UNAVAILABLE_UNTIL.clear()
        kr.clear_gemini_key_cooldowns()

        called_pairs = []

        class _LiveCM:
            def __init__(self, api_key: str, model: str, mode: str):
                self.api_key = api_key
                self.model = model
                self.mode = mode

            async def __aenter__(self):
                called_pairs.append((self.api_key, self.model))
                if self.mode == "cred_then_ok" and self.api_key == "key_bad":
                    raise Exception("1008 API key not valid for live session")
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def send_client_content(self, **kwargs):
                return None

            async def receive(self):
                if self.mode == "slow_narration":
                    yield SimpleNamespace(
                        server_content=SimpleNamespace(
                            model_turn=SimpleNamespace(
                                parts=[SimpleNamespace(inline_data=SimpleNamespace(data=pcm_chunk[:6000]))]
                            ),
                            turn_complete=False,
                            generation_complete=False,
                        )
                    )
                    await asyncio.sleep(0.15)
                    yield SimpleNamespace(
                        server_content=SimpleNamespace(
                            model_turn=SimpleNamespace(
                                parts=[SimpleNamespace(inline_data=SimpleNamespace(data=pcm_chunk[6000:]))]
                            ),
                            turn_complete=True,
                            generation_complete=True,
                        )
                    )
                else:
                    yield SimpleNamespace(
                        server_content=SimpleNamespace(
                            model_turn=SimpleNamespace(
                                parts=[SimpleNamespace(inline_data=SimpleNamespace(data=pcm_chunk))]
                            ),
                            turn_complete=True,
                            generation_complete=True,
                        )
                    )

        def _make_fake_client(mode: str):
            def _client_ctor(*, http_options=None, api_key=""):
                return SimpleNamespace(
                    aio=SimpleNamespace(
                        live=SimpleNamespace(
                            connect=lambda model=None, config=None: _LiveCM(api_key, model, mode)
                        )
                    )
                )
            return _client_ctor

        try:
            with patch.object(kr, "get_gemini_key_candidates", return_value=["key_bad", "key_good"]), \
                 patch.object(genai, "Client", side_effect=_make_fake_client("cred_then_ok")), \
                 patch.object(kr, "promote_gemini_key", lambda k: None):
                res = asyncio.run(vr._synthesize_puck_via_38_live_unlocked("Credential classification check"))
            self.assertIsNotNone(res)
            self.assertEqual(res["model"], "gemini-4-live")
            self.assertNotIn("gemini-4-live", vr._LIVE_MODEL_UNAVAILABLE_UNTIL)
            self.assertEqual(called_pairs, [("key_bad", "gemini-4-live"), ("key_good", "gemini-4-live")])

            # 2. First-audio timeout (first chunk arrives <5.2s) allows full narration completion without discarding audio
            vr._LIVE_MODEL_UNAVAILABLE_UNTIL.clear()
            with patch.object(kr, "get_gemini_key_candidates", return_value=["key_good"]), \
                 patch.object(genai, "Client", side_effect=_make_fake_client("slow_narration")), \
                 patch.object(kr, "promote_gemini_key", lambda k: None):
                res_slow = asyncio.run(vr._synthesize_puck_via_38_live_unlocked("Long narration completion check " + ("a " * 30)))
            self.assertIsNotNone(res_slow)
            self.assertEqual(res_slow["model"], "gemini-4-live")
            self.assertNotIn("gemini-4-live", vr._LIVE_MODEL_UNAVAILABLE_UNTIL)
        finally:
            kr.clear_gemini_key_cooldowns()
            vr._LIVE_MODEL_UNAVAILABLE_UNTIL.clear()


if __name__ == "__main__":
    unittest.main()
