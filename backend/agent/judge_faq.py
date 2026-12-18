"""Single source of the judge / project FAQ injected into every backend DAS system prompt."""

import math

from backend.ml_engine import get_cross_validation_status

# Kept in code (not read from a file at runtime) so no file content flows into model prompts.
# Mirrored verbatim by client/src/agent/judgeFaq.ts and api/edge-chat.js (with 87.8% filled in).
JUDGE_FAQ_TEMPLATE = """JUDGE / PROJECT FAQ (verified facts: answer judges and visitors from these in 1-2 spoken sentences; never invent other numbers, sources, or safeguards):
- Problem and audience: Pathfinder helps engineering students across 9 branches see how placement-ready they are and what to fix first, with resume, coding, interview, and project-proof practice plus a voice mentor in one workspace.
- How the probability is calculated: a RandomForestClassifier (120 trees, 35% weight) on 5 inputs (CGPA, backlogs, internships, communication score, coding score) is blended with a 65% evidence rubric (projects, skills, GitHub, LeetCode, certifications, ATS), then eligibility caps apply, for example at most 74% without a GitHub or LeetCode link, 54% with one backlog, and 42% with two or more.
- Accuracy: {ml_accuracy} mean 5-fold stratified cross-validation accuracy on the 972-record synthetic dataset; that is a dataset-level baseline for the model, not a measure of any one student's readiness, and the score is a demo estimate, not a guarantee.
- Training data and bias: the 972 records are SYNTHETIC, generated to demonstrate the pipeline; they are NOT historical, real, or anonymized student records. Gender, branch, and college are not model inputs, but real-world fairness and calibration are unvalidated because the data is synthetic.
- Versus LinkedIn or resume checkers: those show a profile or score a resume; Pathfinder adds an ML probability with What-If counterfactual sliders, a GitHub proof-of-work audit, live 11-language coding with a complexity viva and mock interviews, JD-tailored ATS resumes, and a voice agent that drives the website.
- Privacy (state only this): sessions use HMAC-SHA256 signed tokens; guest and email logins are tied to a random key kept in that browser, so the same email on another device starts a fresh profile. The profile is kept in browser localStorage and the backend database (SQLite synced to Supabase Postgres); logout ends the session and clears it from the browser, and a signed-in profile can be deleted through the API. Chat messages and profile context are sent to Google Gemini, and traffic uses HTTPS; claim no other encryption.
- Limitations: synthetic training data, dataset-level accuracy only, no live job-market or hiring data, Gemini latency or quota can slow or block replies, and Google sign-in only works on the registered deployed domain."""
# Measured 5-fold stratified CV accuracy of the 120-tree Random Forest on the 972-record synthetic
# dataset; used until the live benchmark (computed in the background at startup) is ready.
FALLBACK_ML_ACCURACY = "87.8%"


def current_ml_accuracy_label() -> str:
    """Live dataset-level CV accuracy as a percentage label, without ever triggering training."""
    status = get_cross_validation_status()
    accuracy = status.get("accuracy")
    if status.get("status") == "ready" and isinstance(accuracy, (int, float)) and math.isfinite(accuracy):
        return f"{accuracy * 100:.1f}%"
    return FALLBACK_ML_ACCURACY


def build_judge_faq_prompt() -> str:
    """Judge FAQ text with the current accuracy filled in."""
    return JUDGE_FAQ_TEMPLATE.replace("{ml_accuracy}", current_ml_accuracy_label())
