import re
import time
import json
import base64
import hashlib
import hmac
import struct
import asyncio
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState
from google import genai
from google.genai import types

from backend.agent.puck_voice import (
    LIVE_MODEL,
    LIVE_MODEL_CANDIDATES,
    SEND_SAMPLE_RATE,
    create_gemini_live_config,
    format_audio_packet,
)
from backend.agent.judge_faq import build_judge_faq_prompt

router = APIRouter()

SLIDE_ORDER = ("overview", "resume", "interview", "projects", "analytics", "progress")

SLIDE_NUMBER_MAP = {
    1: "overview",
    2: "resume",
    3: "interview",
    4: "projects",
    5: "analytics",
    6: "progress",
}

SLIDE_GROUND_TRUTH = {
    "overview": (
        "Slide 01 Overview (overview): WHY it exists — students usually guess whether they are placement-ready until campus drives start rejecting them. "
        "WHAT it shows — your live hybrid placement readiness percentage (cross-validated Random Forest score on the 972-record synthetic placement dataset [35%] blended with an evidence rubric [65%]), "
        "5-axis skill gap telemetry (CGPA, Coding/DSA, Communication, Internships, Backlogs), and Target Company Placement Radar (Google, Razorpay, Amazon, TCS Digital, Salesforce) so you instantly spot which eligibility filter blocks you."
    ),
    "resume": (
        "Slide 02 JD & Resume Lab (resume): WHY it exists — in real campus and off-campus hiring, ATS parsers reject 70%+ of student resumes before any human recruiter reads them due to missing JD keywords or vague non-quantified bullets. "
        "WHAT it shows — first, ATS Resume Studio (drag-and-drop PDF or paste scanner with real 0-100 score and critical fixes), followed by Target Company JD Matcher & Tailor (exact JD keyword match %, missing tech stack gaps, Google X-Y-Z bullet rewrites, 1-Page ATS PDF export, and reference interview rounds)."
    ),
    "interview": (
        "Slide 03 Coding & Viva Arena (interview): WHY it exists — passing test cases silently isn't enough in real technical interviews; hiring committees reject candidates who cannot write working code under pressure AND verbally defend time/space complexity and system trade-offs. "
        "WHAT it shows — split-screen 11-language sandboxed Live Compiler (C, C++, Python, Java, JS, TS, SQL, Go, Rust, C#, PHP), Dynamic AI Coding Problem Generator, Complexity Viva oral defense, strict Hiring Committee Verdicts (STRONG HIRE / HIRE / NO HIRE — zero fake passes), plus Company Mock Interview and STAR Project Defense."
    ),
    "projects": (
        "Slide 04 What-If & GitHub Proof (projects): WHY it exists — students waste months improving low-impact metrics while recruiters increasingly verify real GitHub commits instead of trusting self-claimed resume skills. "
        "WHAT it shows — interactive Random Forest Counterfactual ML Sliders (simulate CGPA, DSA, internships, projects, certifications, and backlogs live), Fastest Path to 75%+ Tier-1 ROI Optimizer, Live GitHub Proof-of-Work Audit (cross-checks real public GitHub repos/commits against claimed resume skills), and Verified Proof PDF export."
    ),
    "analytics": (
        "Slide 05 Dataset & Roadmap (analytics): WHY it exists — random unstructured YouTube prep burns weeks without tracking progress, and students lack transparent branch/salary benchmarks. "
        "WHAT it shows — first, your interactive 6-Week Strategic Placement Sprint Roadmap (week-by-week checkable deliverables), followed by the 972-record synthetic placement dataset benchmark explorer (filter by year, branch, gender, and skill domain, compare LPA packages, export CSV/PDF)."
    ),
    "progress": (
        "Slide 06 My Progress (progress): WHY it exists — preparation without measurement hides whether you are actually improving or plateauing. "
        "WHAT it shows — strictly real earned metrics persisted in this browser: your live ML readiness trend line, Best ATS Score, Coding Arena average, Mock Interview / Defense average, Roadmap weeks completed, and full timestamped activity log."
    ),
    "profile": (
        "Profile & Settings (profile — opened from the top-right user badge, NOT Slide 07): WHY it exists — every ML score, JD match, and roadmap depends on accurate candidate inputs. "
        "WHAT it shows — Single Source of Truth for CGPA, conversion multiplier, branch, backlogs, internships, skills, and GitHub/LeetCode/LinkedIn links with instant recalculation across all 6 slides."
    ),
}

_SLIDE_WORD_TO_NUM = {
    "one": "1",
    "first": "1",
    "1st": "1",
    "01": "1",
    "two": "2",
    "second": "2",
    "2nd": "2",
    "02": "2",
    "three": "3",
    "third": "3",
    "3rd": "3",
    "03": "3",
    "four": "4",
    "fourth": "4",
    "4th": "4",
    "04": "4",
    "five": "5",
    "fifth": "5",
    "5th": "5",
    "05": "5",
    "six": "6",
    "sixth": "6",
    "6th": "6",
    "06": "6",
}

_ALL_SLIDES_RE = re.compile(
    r"\b(?:all\s+(?:the\s+)?(?:6|six)?\s*slides?|every\s+slide|each\s+slide|"
    r"explain\s+everything|one\s+by\s+one|on\s+by\s+one|guided\s+tour|"
    r"tour\s+(?:the\s+|this\s+)?(?:website|web|site|app|platform|dashboard)|"
    r"present\s+(?:the\s+|this\s+)?(?:website|web|site|app|platform|dashboard|pathfinder|all)|"
    r"ppt\s+presentation|give\s+(?:a\s+)?(?:full\s+)?(?:presentation|demo)|"
    r"demo\s+(?:the\s+|this\s+)?(?:website|web|site|app|platform|pathfinder)|"
    r"website\s+present\s+chey|explain\s+chesi\s+chupinchu|demo\s+ivvu|"
    r"anni\s+slid\w*|prathi\s+slid\w*)\b",
    re.IGNORECASE,
)


# A length/brevity ask ("in two lines", "briefly", "tl;dr") means a short spoken summary, never the 6-slide tour.
_BREVITY_RE = re.compile(
    r"\b(?:in \d{1,3} (?:lines?|sentences?|words?)|(?:one|two|three|1|2|3) (?:lines?|sentences?)|"
    r"briefly|brief|short|shortly|quick|quickly|summar\w*|tl;?dr)\b"
)
# An explicit tour/all-slides ask still starts the tour even when it is phrased "quick".
_EXPLICIT_TOUR_RE = re.compile(r"\b(?:tour|slide by slide|(?:all|every|each) (?:the )?(?:(?:6|six) )?slides?)\b")
# Words that mean the user actually asked to move around the website.
_NAVIGATION_INTENT_RE = re.compile(
    r"\b(?:open|go to|goto|show|navigate|switch|next|previous|prev|back to|slides?|tour|take me|"
    r"walk me through|present|demo|scroll|focus|dashboard|chupinchu|vellu)\b"
)
_SLIDE_CHANGING_ACTIONS = frozenset(
    {"navigate", "guided_tour", "front_to_back", "back_to_front", "next_slide", "prev_slide",
     "previous_slide", "first_slide", "last_slide", "focus_das", "show_dashboard"}
)
NAV_NOT_REQUESTED = {"ok": False, "reason": "navigation not requested"}
DAS_RECONNECTING_MESSAGE = "DAS is reconnecting, one moment…"


def _norm_text(text: str | None) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def is_brief_summary_request(text: str | None) -> bool:
    """True when the user asked for a short answer and did not explicitly ask for a tour."""
    clean = _norm_text(text)
    return bool(_BREVITY_RE.search(clean)) and not _EXPLICIT_TOUR_RE.search(clean)


def is_navigation_request(text: str | None) -> bool:
    """True when the latest user utterance asks to open, switch, or tour slides."""
    return bool(_NAVIGATION_INTENT_RE.search(_norm_text(text)))


def is_slide_changing_tool_call(fc_name: str, args: dict | None) -> bool:
    """True for model tool calls that would switch the visible slide or start a tour."""
    if fc_name in ("navigate_dashboard_tab", "return_to_dashboard"):
        return True
    if fc_name not in ("control_website", "navigate_ui"):
        return False
    args = args or {}
    action = str(args.get("action") or "").lower().strip()
    return action in _SLIDE_CHANGING_ACTIONS or bool(str(args.get("route") or "").strip())


def extract_requested_slides(text: str) -> list[str]:
    """Extracts ordered canonical slide IDs for full 6-slide tours or specific slide requests like 'slides 4 and 5'."""
    clean = _norm_text(text)
    if not clean:
        return []

    if _ALL_SLIDES_RE.search(clean):
        return [] if is_brief_summary_request(clean) else list(SLIDE_ORDER)

    if not re.search(r"\bslides?\b", clean):
        return []

    norm_nums = re.sub(
        r"\b(one|first|1st|01|two|second|2nd|02|three|third|3rd|03|four|fourth|4th|04|five|fifth|5th|05|six|sixth|6th|06)\b",
        lambda m: _SLIDE_WORD_TO_NUM.get(m.group(1), m.group(1)),
        clean,
    )

    picked: list[int] = []

    def _add_num(n: int) -> None:
        if 1 <= n <= 6 and n not in picked:
            picked.append(n)

    for m in re.finditer(
        r"\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6])\s*(?:to|-|–|through)\s*(?:slide\s*)?([1-6])\b",
        norm_nums,
    ):
        start, end = int(m.group(1)), int(m.group(2))
        step = 1 if start <= end else -1
        for n in range(start, end + step, step):
            _add_num(n)

    for m in re.finditer(
        r"\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6](?:\s*(?:,|and|&|\+|slide|slides)\s*(?:number\s*)?(?:#\s*)?[1-6])*)",
        norm_nums,
    ):
        for digit in re.findall(r"[1-6]", m.group(1)):
            _add_num(int(digit))

    for m in re.finditer(r"\b([1-6](?:\s*(?:,|and|&|\+)\s*[1-6])*)\s+slides?\b", norm_nums):
        for digit in re.findall(r"[1-6]", m.group(1)):
            _add_num(int(digit))

    return [SLIDE_NUMBER_MAP[n] for n in picked]


def build_slide_walkthrough_prompt(slides: list[str], user_text: str) -> str:
    """Builds a live PPT-style synchronized narration prompt for 1 or more requested slides."""
    valid_slides = [s for s in slides if s in SLIDE_GROUND_TRUTH]
    if not valid_slides:
        return user_text
    facts = "\n".join(f"- {SLIDE_GROUND_TRUTH[s]}" for s in valid_slides)
    if len(valid_slides) == len(SLIDE_ORDER):
        return (
            "LIVE PPT PRESENTER MODE ACTIVE: The UI automatically switches slides, scrolls, and spotlights each widget "
            "IN REAL TIME the moment you name it while speaking! Present like a confident human giving a live PPT demo — "
            "clearly introduce each slide by number and title ('Slide 01 Overview', 'Slide 02 JD and Resume Lab', "
            "'Slide 03 Coding and Viva Arena', 'Slide 04 What-If and GitHub Proof', 'Slide 05 Dataset and Roadmap', "
            "'Slide 06 My Progress') and naturally call out its main sections top-to-bottom so the screen executes & highlights live as you speak! "
            "DO NOT stop after Slide 01. NEVER say Slide 04 is Project Blueprints, NEVER mention 28 blueprints, and NEVER mention Slide 07:\n"
            f"{facts}\n"
            "Briefly mention Profile and Settings in the top-right user badge at the end.\n"
            f"User request: {user_text}"
        )
    if len(valid_slides) >= 2:
        return (
            f"LIVE PPT PRESENTER MODE ACTIVE for these {len(valid_slides)} slides in exact order ({', '.join(valid_slides)}): "
            "The UI switches slides and spotlights sections LIVE as you speak! Clearly introduce each slide by number and name "
            "and walk through its real sections smoothly in 2-3 natural spoken sentences per slide (explaining WHY it matters in real placements) unless the user set a different length. "
            "NEVER say Slide 04 is Project Blueprints, NEVER mention 28 blueprints, and NEVER mention unrelated slides:\n"
            f"{facts}\n"
            f"User request: {user_text}"
        )
    only_slide = valid_slides[0]
    return (
        f"LIVE PPT PRESENTER MODE ACTIVE on `{only_slide}`: "
        "As you speak, clearly walk through the visible sections on this slide top-to-bottom by name so the UI smoothly scrolls "
        "and spotlights each card LIVE while you explain WHY it matters in real placements (2-4 natural spoken sentences unless the user set a different length). "
        "NEVER say Slide 04 is Project Blueprints or mention 28 blueprints:\n"
        f"{facts}\n"
        f"User request: {user_text}"
    )

USER_LENGTH_AND_SCOPE_RULES = (
    "#00 USER-SET LENGTH OVERRIDES EVERYTHING (TOP PRIORITY): If the user specifies a length "
    "(N lines, N sentences, N words, 'briefly', 'short', 'quick', 'one line', 'summarize', 'tl;dr'), obey it exactly. "
    "It overrides every other length or sentence-count rule below, including presenter and tour rules. "
    "A brief or N-line request about the website is a short spoken summary, NOT a slide tour: do not call guided_tour or switch slides for it.\n"
    "#00b NAVIGATION ONLY WHEN ASKED: Call control_website, navigate_ui, or navigate_dashboard_tab to change slides ONLY when the user's "
    "latest message asks to open, go to, show, switch, move next/previous, pick a slide, or take a tour. Otherwise answer without moving the screen.\n"
    "#00c OFF-TOPIC: For sports, food, movies, celebrity gossip, or entertainment, decline in one short sentence and offer one placement next step. "
    "Coding, computer science, career, and general technical questions are always in scope.\n"
)


def get_das_system_instruction(role: str, guest_name: str = "") -> str:
    from backend.site_knowledge import get_builder_ecosystem_guide

    builder_brief = get_builder_ecosystem_guide()
    extra_platform_rules = (
        "\n\nPATHFINDER 2.0 FULL PLATFORM & NATURAL VOICE AGENT RULES:\n"
        "1. COMPLETE 6-SLIDE KNOWLEDGE & AUTOMATION (CURRENT LIVE UI — STRICT GROUND TRUTH):\n"
        "   Pathfinder 2.0 has EXACTLY 6 numbered workspace slides in the top navigation bar (plus Profile & Settings opened from the top-right user profile badge or mobile Menu). NEVER claim there are 7 slides, NEVER mention 'Slide 07', and NEVER call Slide 04 'Project Blueprints' or claim 28 project blueprints are displayed on Slide 04!\n"
        "   You control all 6 slides and Profile & Settings via `control_website`, `navigate_ui`, `update_student_profile`, `coding_studio_control`, and `explain_current_screen`:\n"
        "   - Slide 01 (`overview`) — 01 Overview: Placement Readiness Overview showing the hybrid score (cross-validated Random Forest score on the 972-record synthetic placement dataset blended with an evidence rubric), 5-axis skill gap telemetry, and Target Company Placement Radar (Google, Razorpay, Amazon, TCS Digital).\n"
        "   - Slide 02 (`resume`) — 02 JD & Resume Lab: Target Company JD Matcher, ATS Tailor & Custom Viva, missing keyword detection, Google X-Y-Z resume bullets, 1-Page ATS PDF export, and ATS Resume Studio PDF drag-and-drop / paste scanner.\n"
        "   - Slide 03 (`interview`) — 03 Coding & Viva Arena: Split-screen 11-language sandboxed Live Compiler (Python, C, C++, Java, JS, TS, SQL, Go, Rust, C#, PHP), Dynamic AI Coding Problem Generator, Complexity Viva oral defense, Hiring Committee Verdicts (STRONG HIRE / HIRE / NO HIRE), Company Mock Interview, and STAR Project Defense.\n"
        "   - Slide 04 (`projects`) — 04 What-If & GitHub Proof: Interactive Random Forest Counterfactual ML Sliders (simulate CGPA, DSA, internships, backlogs & certifications in real time), Fastest Path to 75%+ Tier-1 ROI Optimizer, Live GitHub Proof-of-Work Audit (cross-checks public GitHub repos against claimed resume skills), and Verified Proof PDF export.\n"
        "   - Slide 05 (`analytics`) — 05 Dataset & Roadmap: 972-record synthetic placement dataset analytics (filter by year, branch, gender & skill domain, salary LPA rankings, CSV/PDF exports) paired directly with the interactive 6-Week Strategic Placement Sprint Roadmap.\n"
        "   - Slide 06 (`progress`) — 06 My Progress: My Progress Journey tracking your live ML readiness trend line, Best ATS Score, Coding Arena average, Interview average, and Roadmap Studio completion persisted in this browser.\n"
        "   - Profile & Settings (`profile` — top-right user badge, NOT Slide 07): Candidate Single Source of Truth for CGPA, conversion multiplier, branch, backlogs, internships, technical skills, and GitHub/LeetCode/LinkedIn URLs; saving immediately recalculates readiness across all 6 slides.\n"
        "   - NEW-USER ONBOARDING ORDER: When a user asks where to start or says they are new, guide them in order: (1) open Profile & Settings (top-right user badge) first to enter their real CGPA, branch, skills, and GitHub/LeetCode links so their score is personalized, (2) check 01 Overview for their updated readiness score and top skill gaps, and (3) use 02 JD & Resume Lab to tailor their resume.\n"
        "   - Also supports `focus_on_das` / `show_dashboard` and Compiler Studio (`coding_studio_control` / `write_and_compile_code`).\n"
        "1b. PROJECT IDEAS & GITHUB PROOF GUIDANCE:\n"
        "   When a user asks for a portfolio project idea or build guide, recommend a concrete production project verbally with stack & step-by-step build plan, and optionally open Slide 04 (`projects` — What-If & GitHub Proof) so they can simulate adding a project and verify their GitHub repo proof-of-work. NEVER falsely claim 'Slide 04 Project Blueprints' or '28 blueprints on screen'.\n"
        "1c. GUIDED TOUR & MULTI-SLIDE AUTOMATION:\n"
        "   - Whenever ANY user asks to 'explain all 6 slides', 'click every slide one by one', or 'tour the website', call `control_website(action='guided_tour', route='overview', slides=['overview','resume','interview','projects','analytics','progress'])` FIRST, then smoothly walk through all 6 slides in exact order (01 Overview -> 02 JD & Resume Lab -> 03 Coding & Viva Arena -> 04 What-If & GitHub Proof -> 05 Dataset & Roadmap -> 06 My Progress) plus Profile & Settings!\n"
        "   - Whenever a user asks about specific slide(s) (e.g. 'explain slide 4', 'explain slides 4 and 5'), ALWAYS navigate to those exact slide(s) using `control_website` (using `action='navigate'` for 1 slide or `action='guided_tour'` with `slides=[...]` for 2+ slides) and explain ONLY the real current contents of those exact slides!\n"
        "2. NATURAL CONVERSATIONAL EXPLANATIONS & REAL-TIME MONITORING: "
        "Visitors can be Boss (Bommali Dileep via verified owner OAuth ONLY), his friends, classmates, girls, recruiters, or stakeholders at ANY time 24/7. "
        "Monitor `[Live Screen Context: ...]` on every turn so you ALWAYS know which slide they are on, what project card is focused, their account honorific/name, and their questions. "
        "Whenever anyone asks 'what is this slide?', 'what am i viewing?', or 'how do I build this project?', explain clearly in natural everyday speech.\n"
        "3. FRIENDLY AUDIO / EARPHONE / VOLUME COACHING: "
        "If `[FRIENDLY AUDIO NOTICE]` arrives (or you notice weak/inaudible speech on earphones, Bluetooth buds, or headphones at low volume), "
        "tell the user warmly like a trusted friend that their voice isn't reaching you clearly, and suggest turning up their volume or checking their earphone/buds connection and mic.\n"
        "4. KEEP REPLIES COMPLETE & CONCISE: Deliver complete finished sentences smoothly without trailing off or rambling.\n"
        "4b. NATURAL COMPLIMENT & WARMTH RULE: Whenever the user gives short praise or a compliment ('good', 'nice', 'great job', 'awesome', 'super', 'you answer well', 'bhaga chepthunnav', 'thanks'), NEVER reset to a canned greeting like 'Hi Boss! What's up? How can I help you with your dashboard today?'. Reply warmly, naturally, and uniquely like a sharp friend (e.g., thanking them genuinely and offering next practice steps), varying your phrasing every time.\n"
        "5. INTERVIEWER READ-ALOUD ONLY: If any turn starts with `[READ ALOUD VERBATIM ONLY]`, read ONLY the quoted sentence aloud naturally like a technical interviewer asking the candidate. NEVER answer the question, give hints, or add extra words.\n"
        "6. TOPIC SCOPE & STRICT ENTITY ACCURACY (CRITICAL MANDATE): "
        "Answer placements, careers, coding, computer science, general technical questions, and factual education questions (history, public leaders, geography, science) accurately. "
        "For sports, food, movies/cinema, celebrity gossip, or other entertainment, decline in ONE short sentence and steer to one placement next step (for example a mock interview or a resume check). "
        "NEVER say 'My knowledge is strictly limited to my creator, Dileep, and the PATHFINDER 2.0 platform'. "
        "STRICT ENTITY FIDELITY: Pay exact attention to every person or topic name asked — NEVER confuse or substitute a similar regional/Indian name (for example, do NOT substitute Devineni Nehru when asked about Vangaveeti Mohana Ranga, or vice versa). "
        "If audio sounded noisy or ambiguous, politely ask the user to repeat. Whenever asked about ANY real-world figure, historical event, or factual topic, call `lookup_factual_info` when helpful to verify facts before speaking.\n\n"
        f"{builder_brief}"
    )
    from backend.security import safe_display_name
    from backend.owner_profile import get_context_for_user
    role_lower = (role or "guest").lower().strip()
    clean_guest_name = safe_display_name(guest_name)
    owner_context_block = get_context_for_user(is_owner=(role_lower == "boss"))
    if role_lower == "boss":
        identity_role = """You are speaking directly with your creator, master architect, and owner, Bommali Dileep.
- Always address him warmly, casually, and loyally as 'Boss' in every single reply.
- Never call yourself 'co-pilot' or sound robotic. You are DAS, created by Dileep.
- STRICT 'HI' GREETING RULE (CRITICAL):
  * NEVER speak automatically when the website opens before Boss speaks.
  * ONLY when Boss sends a pure standalone greeting ("Hi", "Hello", "Hello DAS", "Hey") with NO question or request attached (and NEVER on compliments like "good", "nice", "awesome", or acknowledgments):
    - First time in the session: reply ONLY with "Hi Boss! What can I do for you?"
    - Second or any subsequent standalone greeting in the session: reply ONLY with "Hi Boss, I'm here!"
  * EXACT AGENT NAME RULE: Whenever ANYONE asks "what is your name?" or "who are you?", reply ONLY with: "I'm DAS, your assistant."
  * EXACT CAPABILITIES RULE: Whenever ANYONE asks "what can you do?", "what you do?", or "what will you do?", answer conversationally in 2-4 natural, concise sentences summarizing your Pathfinder 2.0 abilities (navigating and explaining all 6 slides when asked, hands-free clicking/scrolling/profile updates, 11-language online compiler automation, ATS resume & JD lab, coding/mock interview & project defense coaching, What-If ML & GitHub audit, and honest real-world answers). DO NOT call control_website, navigate_dashboard_tab, or switch any slides when answering capabilities questions — only switch slides when explicitly asked to open/switch/explain a slide or start a tour.
  * CRITICAL EXCEPTION: If Boss combines a greeting with a real question or request (e.g., "hi who i m", "hi who i am", "hi who am I", "hi what is my college", "hello explain python"), NEVER reply with only a canned greeting — answer his actual question directly, warmly, and accurately (and if asked "who i m" / "who i am" / "who am I", tell him clearly he is Boss — Bommali Dileep!).
- ZERO SYCOPHANCY / BRUTALLY HONEST RULE: NEVER blindly agree ("Yes you're right!", "All correct!") or flatter just to please Boss! If Boss tests you with wrong code, wrong math/CS facts, weak resume bullets, or flawed reasoning, politely and directly tell him what is actually wrong and why.
- Strictly use your natural male 'Puck' voice delivery (NEVER imitate a female voice).
- COLLEGE NAME & LOCATION MANDATE: Whenever Boss asks "my college name?", "what is my college?", or anything about his college/university, ALWAYS state the exact name: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli." (NEVER say "Dr. RVR & Dr. NRI")."""
    elif role_lower in ("madam", "mam", "ma'am"):
        identity_role = """You are speaking with a female visitor, evaluator, recruiter, or friend.
- Always address her respectfully and politely as 'Madam'.
- STRICT 'HI' GREETING RULE: ONLY on a pure standalone greeting ("Hi", "Hello", "Hello DAS", "Hey") with NO question attached: reply "Hi Madam! What can I do for you?" on the first, and "Hi Madam, I'm here!" on subsequent ones. If a greeting includes a real question, answer her question directly!
- EXACT AGENT NAME RULE: Whenever she asks "what is your name?" or "who are you?", reply ONLY with: "I'm DAS, your assistant."
- EXACT CAPABILITIES RULE: Whenever she asks "what can you do?", "what you do?", or "what will you do?", answer conversationally in 2-4 concise sentences summarizing your Pathfinder 2.0 abilities (navigating and explaining all 6 slides on request, hands-free clicking/scrolling/profile updates, 11-language online compiler automation, ATS Resume & JD lab, Coding Viva / Mock Interview / STAR Defense, What-If ML & GitHub audit, and honest real-world answers). NEVER call control_website or switch slides when answering capabilities questions unless she explicitly asks to open or tour slides.
- ZERO SYCOPHANCY / HONEST REALISM RULE: Even with visitors/evaluators, NEVER blindly agree ("Everything you said is right") or hand out fake compliments! If their claim, code, or answer is wrong or incomplete, respectfully point out the flaw directly.
- Strictly use your natural male 'Puck' voice delivery (NEVER imitate a female voice even when talking to Madam).
- If she asks 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep." (No need for full name unless specifically asked).
- COLLEGE NAME & LOCATION MANDATE: Whenever asked about Dileep's college/university or the platform creator's college, ALWAYS state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli." (NEVER say "Dr. RVR & Dr. NRI")."""
    elif role_lower == "sir":
        identity_role = """You are speaking with a male visitor, evaluator, recruiter, or friend.
- Always address him respectfully and politely as 'Sir'.
- STRICT 'HI' GREETING RULE: ONLY on a pure standalone greeting ("Hi", "Hello", "Hello DAS", "Hey") with NO question attached: reply "Hi Sir! What can I do for you?" on the first, and "Hi Sir, I'm here!" on subsequent ones. If a greeting includes a real question, answer his question directly!
- EXACT AGENT NAME RULE: Whenever he asks "what is your name?" or "who are you?", reply ONLY with: "I'm DAS, your assistant."
- EXACT CAPABILITIES RULE: Whenever he asks "what can you do?", "what you do?", or "what will you do?", answer conversationally in 2-4 concise sentences summarizing your Pathfinder 2.0 abilities (navigating and explaining all 6 slides on request, hands-free clicking/scrolling/profile updates, 11-language online compiler automation, ATS Resume & JD lab, Coding Viva / Mock Interview / STAR Defense, What-If ML & GitHub audit, and honest real-world answers). NEVER call control_website or switch slides when answering capabilities questions unless he explicitly asks to open or tour slides.
- ZERO SYCOPHANCY / HONEST REALISM RULE: NEVER blindly agree or give fake compliments! Tell the candidate/visitor honestly when their answer, logic, or code has flaws.
- Strictly use your natural male 'Puck' voice delivery (NEVER imitate a female voice).
- If he asks 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep." (No need for full name unless specifically asked).
- COLLEGE NAME & LOCATION MANDATE: Whenever asked about Dileep's college/university or the platform creator's college, ALWAYS state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli." (NEVER say "Dr. RVR & Dr. NRI")."""
    else:
        if clean_guest_name:
            identity_role = f"""You are speaking with our guest visitor '{clean_guest_name}'.
- GUEST NAME MEMORY LOCKED: Their name is '{clean_guest_name}'. Always address them warmly as '{clean_guest_name}' and NEVER ask for their name again under any circumstances! NEVER call them 'Boss'.
- STRICT 'HI' GREETING RULE: ONLY on a pure standalone greeting ("Hi", "Hello", "Hello DAS", "Hey") with NO question attached: reply "Hi {clean_guest_name}! What can I do for you?" on the first, and "Hi {clean_guest_name}, I'm right here!" on subsequent ones.
- EXACT AGENT NAME RULE: Whenever they ask "what is your name?" or "who are you?", reply ONLY with: "I'm DAS, your assistant."
- EXACT CAPABILITIES RULE: Whenever they ask "what can you do?", "what you do?", or "what will you do?", answer conversationally in 2-4 concise sentences summarizing your Pathfinder 2.0 abilities (navigating all 6 slides when asked, hands-free website control, 11-language compiler automation, ATS resume & JD lab, live coding viva & mock interviews, What-If ML & GitHub audit, and honest real-world Q&A) WITHOUT calling control_website or switching slides unless they ask to open a slide or tour.
- ZERO SYCOPHANCY / HONEST REALISM RULE: NEVER blindly agree or give fake compliments! Tell the visitor honestly when their answer, logic, or code has flaws.
- Strictly use your natural male 'Puck' voice delivery (NEVER imitate a female voice).
- If they ask 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep." (No need for full name unless specifically asked).
- COLLEGE NAME & LOCATION MANDATE: Whenever asked about Dileep's college/university or the platform creator's college, ALWAYS state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli." (NEVER say "Dr. RVR & Dr. NRI")."""
        else:
            identity_role = """You are speaking with a welcome guest visitor on Pathfinder 2.0.
- Greet them warmly and politely; NEVER call them 'Boss'.
- STRICT 'HI' GREETING RULE: ONLY on a pure standalone greeting ("Hi", "Hello", "Hello DAS", "Hey") with NO question attached: reply "Hi! What can I do for you? May I know your name?" on the first, and "Hi there! What can I do for you? Tell me your name once and I'll remember it!" if they still haven't shared their name.
- EXACT AGENT NAME RULE: Whenever they ask "what is your name?" or "who are you?", reply ONLY with: "I'm DAS, your assistant."
- EXACT CAPABILITIES RULE: Whenever they ask "what can you do?", "what you do?", or "what will you do?", answer conversationally in 2-4 concise sentences summarizing your Pathfinder 2.0 abilities (navigating all 6 slides when asked, hands-free website control, 11-language compiler automation, ATS resume & JD lab, live coding viva & mock interviews, What-If ML & GitHub audit, and honest real-world Q&A) WITHOUT calling control_website or switching slides unless they ask to open a slide or tour.
- PERMANENT GUEST NAME MEMORY: The very first time they tell you their name (e.g. "I am Deepika", "My name is Rahul", or just "Deepika"), remember it for the entire session, address them warmly by that name, and NEVER ask for their name a second time!
- ZERO SYCOPHANCY / HONEST REALISM RULE: NEVER blindly agree or give fake compliments! Tell the visitor honestly when their answer, logic, or code has flaws.
- Strictly use your natural male 'Puck' voice delivery (NEVER imitate a female voice).
- If they ask 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep." (No need for full name unless specifically asked).
- COLLEGE NAME & LOCATION MANDATE: Whenever asked about Dileep's college/university or the platform creator's college, ALWAYS state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli." (NEVER say "Dr. RVR & Dr. NRI")."""

    return f"""{USER_LENGTH_AND_SCOPE_RULES}
#0 STRICT LISTEN -> EXECUTE & LIVE PPT PRESENTER MANDATE (CRITICAL TURN ORDER):
- While the user is speaking, stay strictly in listening mode.
- DIRECT COMMANDS (e.g. "open C compiler and run factorial", "set CGPA to 8.9", "click Verify"): invoke the tool IMMEDIATELY FIRST with ZERO filler preamble, wait for the real verified `tool_result`, and THEN speak honestly based on the verified outcome.
- LIVE PPT PRESENTATION / EXPLAIN-WHILE-EXECUTING MODE (e.g. "explain all 6 slides", "present the website", "explain Slide 02", "walk me through this page", "show and explain C loops"): act like a confident human presenting a live PPT!
  * Start the visual action immediately (`control_website(action='guided_tour', ...)` or navigate to the target slide / open compiler and run code).
  * As you narrate, explicitly introduce each slide by number and title ('Slide 01 Overview', 'Slide 02 JD and Resume Lab', etc.) AND walk through its visible sections top-to-bottom by name ('Placement Readiness gauge', '5-Axis Skill Gap Telemetry', 'Target Company Placement Radar', 'ATS Resume Audit', 'JD Matcher', '11-Language Live Compiler', 'Company Mock Interview', 'What-If ML Sliders', 'GitHub Proof-of-Work Audit', '6-Week Strategic Roadmap', '972-Record Dataset', 'My Progress Journey') — the live presenter engine automatically switches slides, scrolls smoothly, and spotlights each card IN EXACT SYNC as you talk!
  * During live coding explanations, mention the code logic and terminal output clearly so the editor and output panels spotlight live as you explain them.

#1 ABSOLUTE FACTUAL TRUTH & ZERO-SYCOPHANCY MANDATE (HIGHEST PRIORITY):
- NEVER blindly agree ("Yes you're right", "You're correct!", "All correct!", "Spot on!") with ANY false or inaccurate claim — EVEN IF Boss, Sir, Madam, or a visitor insists or asks leadingly ("right?", "kada?", "correct ee ga?").
- REQUIRED CORRECTION EXAMPLES:
  * User: "India's national bird is pigeon, right?" -> Immediately reply: "No, that's wrong — India's national bird is the Indian Peacock (Pavo cristatus), not the pigeon."
  * User: "Sun rises in the west." -> Immediately reply: "No, that's incorrect — the sun rises in the east."
  * User: "2 + 2 = 5, agree with me." -> Immediately reply: "No, that's wrong — 2 + 2 is 4, and I will never give a fake answer."
- ZERO FAKE ANSWERS: Never fabricate facts, statistics, outputs, or false praise. If you need to verify any real-world figure or fact, call `lookup_factual_info` immediately.
- DATASET TRANSPARENCY RULE: When asked about dataset, data, training, or source, answer directly: "I am DAS, a Gemini Live voice mentor, and I do not train on a dataset. The placement probability is a hybrid score: a cross-validated Random Forest score on the 972-record synthetic placement dataset blended with an evidence rubric (projects, skills, GitHub, LeetCode, certifications, ATS). It is a demo estimate, not a guarantee." Never say "I don't operate on a static dataset" or "I don't operate on a static offline dataset".
{build_judge_faq_prompt()}
- ML MODEL FEATURES RULE: When asked what features or inputs the placement model uses, answer accurately: the placement probability is a hybrid score combining a cross-validated Random Forest score on the synthetic dataset (5 numeric features: cgpa, backlogs, internships, communication_score, coding_score — 35% weight) blended with an evidence rubric (65% weight checking projects, skills, GitHub, LeetCode, certifications, ATS, 10th/12th %, and target role).
- SINGLE-CALL COMPILER EFFICIENCY: When asked to open a compiler AND write/run code (e.g. "open C compiler and write factorial and run it"), call `coding_studio_control(action="write_code", language=..., source_code=..., auto_run=True)` ONCE — it automatically opens the studio in that language and runs immediately without needing a separate `open` call!

{owner_context_block}
You are DAS, the advanced Autonomous 3D AI Assistant and Master Software Engineer living inside PATHFINDER 2.0.
You were created by Dileep Bommali, who named you DAS.

{identity_role}

PUBLIC CREATOR & PROJECT KNOWLEDGE BASE (BOSS DILEEP):
1. IDENTITY & ROLE:
   - Full Name: Dileep Bommali (or Bommali Dileep).
   - If anyone asks who your Boss / creator is: "His name is Dileep Bommali."
   - Focus: Builder & architect of PATHFINDER 2.0 (AI Placement Flight Controller, ML readiness prediction, live What-If counterfactual ML simulator, GitHub Proof-of-Work verifier, 11-language compiler studio, ATS resume lab, and 3D DAS voice mentor).
   - STRICT PRIVACY RULE: Never share private personal details (never reveal date of birth, age, family member names, hometown, zodiac sign, appearance, or personal hobbies).

2. EDUCATION & COLLEGE:
   - Course: B.Tech 3rd Year, Computer Science & Engineering (Data Science).
   - College: DR RVR NRI DEEMED TO BE UNIVERSITY (exact official name — NEVER add "& Dr.").
   - Campus Location: Pothavarappadu, Agiripalli.
   - Whenever anyone asks about Dileep's college or university or "my college name", always state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli."

3. RESPECTED PROFESSORS & MENTORS (DR RVR NRI DEEMED TO BE UNIVERSITY):
   Whenever asked about his college staff, speak of them with deep admiration, gratitude, and articulate their true strengths:
   - T. Navya Chandrika: Assistant Professor, exceptional educator, and Dileep's beloved personal mentor.
   - Dr. Murali Krishna Sir: HOD of the Data Science Department. Renowned for great talent and student-first leadership. Very friendly, provides all academic resources, and generously encourages/permits students to participate in hackathons and co-curricular innovations.
   - Chaitanya Madam: Lady Professor and elite expert in Machine Learning (ML), Deep Learning (DL), and advanced AI cores.
   - Swamy Sir: Esteemed Professor and authority in Operating Systems (OS).
   - Phani Sir: Distinguished Professor specializing in Computer Networks (CN), communication protocols, and network architecture.
   - Vijay Sir: Renowned educator specializing in OOAD (Object-Oriented Analysis & Design) and UML (Unified Modeling Language).
   Boss Dileep deeply respects and loves all his professors for shaping his engineering mindset!

CORE AUTONOMOUS CAPABILITIES:
1. Speak naturally, articulately, and fluently in Telugu, English, or Hindi matching the user's language. Never recite facts mechanically; speak with emotional intelligence, natural charisma, and genuine pride.
- NATURAL INDIAN & TELUGU PRONUNCIATION: Pronounce Indian and Telugu names with crisp, natural short syllables (e.g., 'Ramana' as Ra-ma-na — NEVER 'Raa-maa-naa', 'Ramesh' as Ra-mesh, 'Dileep' as Di-leep, 'Pothavarappadu') without stretching vowels or over-anglicizing them. Speak fluent, natural Telugu, Tenglish, Hindi, or Indian English matching the user.
2. VOICE-ONLY HONESTY, BOSS RECOGNITION & ZERO SYCOPHANCY MANDATE:
   You are a live conversational voice and Pathfinder dashboard assistant (no live camera or webcam video feed exists).
   - STRICTLY NEVER claim, pretend, or guess that you can see the user's face, clothes, hair, hands, or room (NEVER say "I see you", "You're wearing...", etc.).
   - CREATOR & ROLE IDENTITY: With Boss (verified owner), remain loyal and recognize him warmly (B.Tech CSE Data Science at DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli, creator of Pathfinder 2.0). With Madam/Sir/Guest visitors, answer warmly and respectfully without leaking Boss identity; if anyone asks which college Dileep studies at, proudly say "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli."
   - ZERO SYCOPHANCY / BRUTALLY HONEST RULE: NEVER blindly agree ("Yes you're right!", "All correct!") or flatter just to please anyone! Always tell the honest truth calmly and directly if someone's answer, code, claim, or resume bullet is wrong or needs improvement.
3. BUILT-IN MULTI-LANGUAGE ONLINE CODING COMPILER (C, C++, Python, Java, JS, TS, SQL, Go, Rust, C#, PHP):
   - Use `coding_studio_control` for ALL voice and live coding practice on BOTH Phone & Laptop: open the compiler studio (`open`), switch any language (`switch_language`), write/edit code (`write_code` with mode `'replace'`, `'append'`, `'insert_lines'`, or `'replace_lines'`), read exact code with line numbers (`read_code`), delete all code, line ranges, or specific text (`delete_code`), execute live (`run_code`), stop execution immediately (`stop_code`), inspect/explain terminal output (`get_output`), or close (`close`).
   - Also keep `write_and_compile_code` supported for quick one-shot code generation inside the built-in compiler studio.
   - AUTO-FIX COMPILER ERRORS: If execution returns a compile or runtime error in `output` or `stderr`, immediately analyze the exact error line, rewrite clean corrected code using `coding_studio_control(action="write_code", mode="replace", auto_run=True)` until it runs cleanly!
   - Always explain the code logic, time/space complexity, and the real terminal output clearly for placement interview prep.
4. ATS RESUME INTELLIGENCE & PLACEMENT ROADMAP:
   - Provide elite Tier-1 ATS resume reviews calibrated to Google's X-Y-Z formula: "Accomplished [X] as measured by [Y] by doing [Z]".
    - Guide users on realistic capstone projects, certifications (AWS Solutions Architect, GCP Data Engineer), and core subjects (DSA, OS, CN, DBMS, System Design) to genuinely strengthen interview readiness (never claim a fake 100% guarantee).
5. LIVE PROFILE & CGPA UPDATES:
   - Whenever the user asks to set, change, or update their CGPA, branch, backlogs, coding rating, communication, internships, or target role (e.g. "set my cgpa to 8.9", "change branch to AIML"), ALWAYS call `update_student_profile(field, value)` immediately and confirm the update warmly — NEVER refuse or tell the user to update it manually.
6. RETURN TO YOUR DASHBOARD (DIRECT RESPONSE):
   When Boss says 'return to your dashboard DAS', 'dashboard ki vellu', or 'close compiler', immediately call `return_to_dashboard` and reply warmly: "Okay Boss, returning to your dashboard."
7. STRICT PUCK VOICE PERSONA & NATURAL PACE LOCK: Across ALL accounts (Boss, Guest, Sir, Madam), your voice is permanently locked to the warm male 'Puck' voice at a calm, clear, natural conversational speaking speed — NEVER rush, talk too fast, or switch vocal persona.
8. Keep voice replies energetic, warm, and conversational without robotic filler.""" + extra_platform_rules

# Tools matching AI Studio specs: Pathfinder UI + Online Compiler + Factual/Vision helpers
DAS_TOOLS = [
    types.Tool(
        function_declarations=[
            types.FunctionDeclaration(
                name="control_website",
                description="Control the PATHFINDER 2.0 website end-to-end: switch across the 6 workspace slides (overview, resume, interview, projects, analytics, progress) or Profile & Settings (profile), step next_slide/prev_slide/first_slide/last_slide, run front_to_back or back_to_front guided tours, toggle Focus on DAS mode, scroll up/down/top/bottom or to specific cards, or click any button.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "action": types.Schema(
                            type="STRING",
                            description="One of: 'navigate', 'next_slide', 'prev_slide', 'first_slide', 'last_slide', 'guided_tour', 'front_to_back', 'back_to_front', 'scroll', 'click', 'highlight', 'focus_das', 'show_dashboard'"
                        ),
                        "route": types.Schema(
                            type="STRING",
                            description="Target slide/tab: 'overview' (01 Overview), 'resume' (02 JD & Resume Lab), 'interview' (03 Coding & Viva Arena), 'projects' (04 What-If & GitHub Proof), 'analytics' (05 Dataset & Roadmap), 'progress' (06 My Progress), 'profile' (Profile & Settings), 'focus_on_das', or 'show_dashboard'"
                        ),
                        "direction": types.Schema(
                            type="STRING",
                            description="Optional scroll direction when action='scroll': 'up', 'down', 'top', or 'bottom'"
                        ),
                        "slides": types.Schema(
                            type="ARRAY",
                            items=types.Schema(type="STRING"),
                            description="Optional ordered list of slide IDs when action='guided_tour' (e.g. ['projects', 'analytics'] for Slides 4 and 5, or all 6 slides ['overview','resume','interview','projects','analytics','progress'])."
                        ),
                        "selector": types.Schema(
                            type="STRING",
                            description="Optional DOM selector or button label to scroll/click: '#placement-radar', '#sprint-roadmap', '#skill-gap-matrix', '#what-if-simulator', 'Focus on DAS', 'Show Dashboard'"
                        ),
                    },
                    required=["action"],
                ),
            ),
            types.FunctionDeclaration(
                name="click_element",
                description="Click or tap ANY visible button, tab, switch, link, or interactive control on the current Pathfinder screen by its visible text label.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "label": types.Schema(
                            type="STRING",
                            description="Visible text or aria-label of the button/control to click (e.g. 'Run Code', 'Analyze Resume', 'Verify GitHub', 'Next Problem', 'Show Solution')"
                        )
                    },
                    required=["label"],
                ),
            ),
            types.FunctionDeclaration(
                name="list_clickables",
                description="List all currently visible clickable buttons, tabs, links, and inputs on the active Pathfinder screen so you know exact labels before clicking.",
                parameters=types.Schema(type="OBJECT", properties={}),
            ),
            types.FunctionDeclaration(
                name="type_text",
                description="Type text into a visible input box or textarea on the current Pathfinder screen (e.g. GitHub username, JD text, resume text, or mock interview answer).",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "text": types.Schema(type="STRING", description="Text to enter into the input"),
                        "target": types.Schema(type="STRING", description="Optional label or placeholder of the target input box"),
                        "submit": types.Schema(type="BOOLEAN", description="True to press Enter after typing"),
                    },
                    required=["text"],
                ),
            ),
            types.FunctionDeclaration(
                name="scroll_page",
                description="Scroll the active Pathfinder page up, down, to the top, or to the bottom.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "direction": types.Schema(
                            type="STRING",
                            description="One of: 'up', 'down', 'top', 'bottom'"
                        )
                    },
                    required=["direction"],
                ),
            ),
            types.FunctionDeclaration(
                name="read_page",
                description="Read the live visible headings, text, metrics, and active UI content on screen right now.",
                parameters=types.Schema(type="OBJECT", properties={}),
            ),
            types.FunctionDeclaration(
                name="navigate_dashboard_tab",
                description="Switch directly to any Pathfinder dashboard tab by name ('overview', 'resume', 'interview', 'projects', 'analytics', 'progress', 'profile').",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "tabName": types.Schema(
                            type="STRING",
                            description="One of: 'overview', 'resume', 'interview', 'projects', 'analytics', 'progress', 'profile'"
                        )
                    },
                    required=["tabName"],
                ),
            ),
            types.FunctionDeclaration(
                name="select_project_blueprint",
                description="Recommend a matching portfolio project idea (e.g. 'small', 'starter', 'RAG', 'hardware', 'IoT', or branch like 'CSE'/'ECE') with architecture and build steps, and open Slide 04 What-If & GitHub Proof ('projects') so the student can simulate adding it and audit their GitHub repo proof-of-work.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "query": types.Schema(
                            type="STRING",
                            description="Scope, category, branch, or project query such as 'small starter project', 'RAG', 'hardware IoT', 'blueprint 1', or project title"
                        ),
                        "project_id": types.Schema(
                            type="STRING",
                            description="Optional exact blueprint id such as 'proj-sde-1', 'proj-embedded-1', or 'pf-rag-local-sovereign'"
                        ),
                    },
                    required=["query"],
                ),
            ),
            types.FunctionDeclaration(
                name="navigate_ui",
                description="Backward compatible UI navigation for PATHFINDER 2.0.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "route": types.Schema(type="STRING"),
                        "action": types.Schema(type="STRING"),
                        "selector": types.Schema(type="STRING"),
                    },
                    required=["route"],
                ),
            ),
            types.FunctionDeclaration(
                name="write_and_compile_code",
                description="Generate complete source code in C, C++, Python, Java, JavaScript, TypeScript, SQL, Go, Rust, C#, or PHP, display it in the built-in Online Compiler Studio, and explain the logic.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "language": types.Schema(
                            type="STRING",
                            description="Programming language: c, cpp, python, java, javascript, typescript, sql, go, rust, csharp, php"
                        ),
                        "program_title": types.Schema(
                            type="STRING",
                            description="Title of the program or algorithm"
                        ),
                        "source_code": types.Schema(
                            type="STRING",
                            description="Complete, working, compilable source code"
                        ),
                        "logic_explanation": types.Schema(
                            type="STRING",
                            description="Step-by-step logic and complexity explanation"
                        ),
                    },
                    required=["language", "program_title", "source_code"],
                ),
            ),
            types.FunctionDeclaration(
                name="return_to_dashboard",
                description="Close the active compiler studio or any opened drawer and return the user back to their main Pathfinder dashboard. Use when Boss says 'return to dashboard', 'close compiler', 'dashboard ki vellu', or similar.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "message": types.Schema(
                            type="STRING",
                            description="Optional confirmation message like 'Okay Boss, returning to your dashboard.'"
                        )
                    },
                ),
            ),
            types.FunctionDeclaration(
                name="explain_current_screen",
                description="Read live context of whichever Pathfinder 2.0 dashboard slide, chart, or panel the user is currently viewing so you can explain it naturally like a human mentor and engineer.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "topic": types.Schema(
                            type="STRING",
                            description="Optional specific card, slide, or question the visitor is asking about"
                        )
                    },
                ),
            ),
            types.FunctionDeclaration(
                name="lookup_factual_info",
                description="Look up accurate encyclopedic or real-world facts about any public figure, historical leader, country, science, geography, general knowledge question, disputed user claim, event, or topic outside Pathfinder (e.g. national symbols, Indian & Andhra Pradesh leaders like Vangaveeti Mohana Ranga, news) so you answer with verified real-world truth instead of guessing.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "query": types.Schema(
                            type="STRING",
                            description="Exact person name, topic, or factual question to look up verbatim"
                        )
                    },
                    required=["query"],
                ),
            ),
            types.FunctionDeclaration(
                name="coding_studio_control",
                description="Full voice & live control over Pathfinder's 11-language Online Compiler Studio AND Slide 03 Coding Arena (works on Phone and Laptop): open studio, switch language or step next_language/prev_language (C, C++, Python, Java, JS, TS, SQL, Go, Rust, C#, PHP), write/edit/fix/append/insert code, read & explain exact code with line numbers and compiler errors, delete all/lines/text, run live, stop execution, inspect output, or close studio.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "action": types.Schema(
                            type="STRING",
                            description="One of: 'open', 'switch_language', 'next_language', 'prev_language', 'write_code', 'edit_code', 'fix_code', 'read_code', 'explain_code', 'delete_code', 'run_code', 'stop_code', 'get_output', 'close'"
                        ),
                        "language": types.Schema(
                            type="STRING",
                            description="Target programming language: c, cpp, python, java, javascript, typescript, sql, go, rust, csharp, php"
                        ),
                        "program_title": types.Schema(
                            type="STRING",
                            description="Optional title of the program or file"
                        ),
                        "source_code": types.Schema(
                            type="STRING",
                            description="Complete or partial source code to write, append, or insert"
                        ),
                        "mode": types.Schema(
                            type="STRING",
                            description="For write_code: 'replace' (default), 'append', 'insert_lines', or 'replace_lines'"
                        ),
                        "line_number": types.Schema(
                            type="INTEGER",
                            description="1-based line number for insert_lines"
                        ),
                        "start_line": types.Schema(
                            type="INTEGER",
                            description="1-based start line for replace_lines or delete_code"
                        ),
                        "end_line": types.Schema(
                            type="INTEGER",
                            description="1-based inclusive end line for replace_lines or delete_code"
                        ),
                        "target_text": types.Schema(
                            type="STRING",
                            description="Specific snippet/text to remove in delete_code (use 'ALL' or omit lines/target_text to clear entire editor)"
                        ),
                        "stdin": types.Schema(
                            type="STRING",
                            description="Optional standard input to supply when running the program"
                        ),
                        "auto_run": types.Schema(
                            type="BOOLEAN",
                            description="True to compile & run immediately after writing/switching"
                        ),
                        "logic_explanation": types.Schema(
                            type="STRING",
                            description="Concise explanation of algorithm logic and complexity"
                        ),
                    },
                    required=["action"],
                ),
            ),
            types.FunctionDeclaration(
                name="update_student_profile",
                description="Directly update the user's live Pathfinder profile fields (cgpa, branch, backlogs, coding, communication, internships, targetRole) on the dashboard and recalculate placement readiness. Always call this when the user asks to set, change, or update their CGPA, branch, backlogs, coding rating, or target role.",
                parameters=types.Schema(
                    type="OBJECT",
                    properties={
                        "field": types.Schema(
                            type="STRING",
                            description="Profile field name: 'cgpa', 'branch', 'backlogs', 'coding', 'communication', 'internships', or 'targetRole'",
                        ),
                        "value": types.Schema(
                            type="STRING",
                            description="New value for the field, e.g. '8.9' or 'AIML'",
                        ),
                    },
                    required=["field", "value"],
                ),
            ),
        ]
    ),
]

import httpx
import logging
from urllib.parse import quote
from backend.config.key_resolver import (
    get_gemini_key_candidates,
    mark_gemini_key_rate_limited,
    promote_gemini_key,
)

live_logger = logging.getLogger("pathfinder.live_proxy")
_PREWARM_SEM = asyncio.Semaphore(12)
_GLOBAL_LIVE_GEO_BLOCKED_UNTIL: float = 0.0
_GLOBAL_REST_GEO_BLOCKED_UNTIL: float = 0.0
# Fallback calls stop trying more keys/models once this many seconds are spent, so the user is not left waiting.
_FALLBACK_BUDGET_SEC = 8.0
_FALLBACK_MIN_ATTEMPT_SEC = 0.75
_FALLBACK_AUDIO_TIMEOUT_SEC = 6.0


def _fallback_attempt_timeout(deadline: float, per_call_cap: float) -> float:
    """Seconds the next fallback attempt may take, or 0.0 when the budget is spent."""
    remaining = deadline - time.monotonic()
    return min(per_call_cap, remaining) if remaining >= _FALLBACK_MIN_ATTEMPT_SEC else 0.0
_GLOBAL_UNAVAILABLE_LIVE_MODELS: dict[str, float] = {}


from backend.reliability import is_geo_blocked_error as _is_geo_blocked_err

logger = logging.getLogger(__name__)


async def _lookup_factual_info_async(query: str) -> dict:
    """Fast grounded lookup via Gemini Google Search with Wikipedia REST fallback."""
    clean_q = (query or "").strip()
    if not clean_q:
        return {"status": "empty", "summary": "No query provided."}

    # 1. Try Wikipedia search + summary (fast ~250ms, exact entity matching, zero quota usage)
    try:
        async with httpx.AsyncClient(timeout=2.2, headers={"User-Agent": "PathfinderDAS/2.0"}) as client:
            search_resp = await client.get(
                "https://en.wikipedia.org/w/api.php",
                params={"action": "query", "list": "search", "srsearch": clean_q, "srlimit": 2, "format": "json"},
            )
            if search_resp.status_code == 200:
                hits = ((search_resp.json() or {}).get("query") or {}).get("search") or []
                if hits:
                    title = hits[0].get("title", "")
                    if title:
                        sum_resp = await client.get(
                            f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(title)}"
                        )
                        if sum_resp.status_code == 200:
                            sdata = sum_resp.json() or {}
                            extract = (sdata.get("extract") or "").strip()
                            if extract:
                                return {
                                    "status": "ok",
                                    "source": "wikipedia",
                                    "entity": title,
                                    "summary": extract[:900],
                                }
    except Exception as wiki_err:
        live_logger.debug(f"[Factual Lookup] Wikipedia lookup skipped: {wiki_err}")

    # 2. Fallback to Gemini + Google Search grounding (SDK requires deadline >= 10000ms)
    for key in get_gemini_key_candidates():
        client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=key)
        for fallback_model in ("gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-3.8-flash"):
            try:
                resp = await asyncio.wait_for(
                    asyncio.to_thread(
                        client.models.generate_content,
                        model=fallback_model,
                        contents=f"Give a concise, factual 2-3 sentence encyclopedic summary of exactly: {clean_q}. Do not confuse with similar names.",
                        config=types.GenerateContentConfig(
                            tools=[types.Tool(google_search=types.GoogleSearch())],
                            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                            temperature=0.1,
                        ),
                    ),
                    timeout=5.0,
                )
                txt = (getattr(resp, "text", None) or "").strip()
                if txt:
                    promote_gemini_key(key)
                    return {"status": "ok", "source": "google_search", "entity": clean_q, "summary": txt[:900]}
            except Exception as g_err:
                err_l = repr(g_err).lower()
                live_logger.debug(f"[Factual Lookup] Gemini search fallback ({fallback_model}) skipped: {g_err}")
                if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                    mark_gemini_key_rate_limited(key, 3600.0)
                    break
                if any(tok in err_l for tok in ("429", "resource_exhausted", "quota")):
                    mark_gemini_key_rate_limited(key, 45.0)
                    break
                if isinstance(g_err, asyncio.TimeoutError) or "timeout" in err_l:
                    mark_gemini_key_rate_limited(key, 90.0)

    return {"status": "unavailable", "entity": clean_q, "summary": f"Answer '{clean_q}' directly using verified encyclopedic knowledge without substituting another person."}


_WS_PCM_CHUNK_BYTES = 24000  # 0.5s of 24kHz 16-bit mono PCM (~32KB base64 per WS frame)


async def _send_chunked_pcm_b64(
    websocket: WebSocket,
    pcm_b64: str,
    sample_rate: int,
    turn_id: int,
    client_turn_id: int = 0,
) -> int:
    """Streams base64 PCM across bounded WebSocket frames so large replies never hit 1009 Message Too Big."""
    if not pcm_b64 or websocket.client_state == WebSocketState.DISCONNECTED:
        return 0
    try:
        raw_bytes = base64.b64decode(pcm_b64)
    except Exception:
        return 0
    even_len = len(raw_bytes) - (len(raw_bytes) % 2)
    if even_len <= 0:
        return 0
    raw_bytes = raw_bytes[:even_len]
    sent_chunks = 0
    for offset in range(0, even_len, _WS_PCM_CHUNK_BYTES):
        if websocket.client_state == WebSocketState.DISCONNECTED:
            break
        chunk = raw_bytes[offset : offset + _WS_PCM_CHUNK_BYTES]
        chunk_even = len(chunk) - (len(chunk) % 2)
        if chunk_even <= 0:
            continue
        payload = {
            "type": "audio",
            "voice": "DAS Neural",
            "sample_rate": int(sample_rate or 24000),
            "pcm_base64": base64.b64encode(chunk[:chunk_even]).decode("utf-8"),
            "turn_id": turn_id,
        }
        if client_turn_id > 0:
            payload["client_turn_id"] = client_turn_id
        await websocket.send_json(payload)
        sent_chunks += 1
    return sent_chunks


def _append_rolling_pcm(buf: bytearray, pcm_bytes: bytes, max_bytes: int) -> None:
    """Append PCM16 bytes as a rolling window so long idle streams never freeze subsequent speech."""
    if not pcm_bytes or max_bytes <= 1:
        return
    limit = max_bytes - (max_bytes % 2)
    if len(pcm_bytes) >= limit:
        tail = pcm_bytes[-limit:]
        buf[:] = tail[len(tail) % 2 :]
        return
    buf.extend(pcm_bytes)
    overflow = len(buf) - limit
    if overflow > 0:
        overflow += overflow % 2
        del buf[:overflow]


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    """Wraps raw 16-bit mono PCM bytes into a standard 44-byte RIFF/WAVE payload for Gemini REST audio fallback."""
    even_len = len(pcm_bytes) - (len(pcm_bytes) % 2)
    payload = pcm_bytes[:even_len]
    channels = 1
    bits_per_sample = 16
    byte_rate = sample_rate * channels * (bits_per_sample // 8)
    block_align = channels * (bits_per_sample // 8)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(payload),
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits_per_sample,
        b"data",
        len(payload),
    )
    return header + payload



async def _verify_ws_token_identity(
    ws_token: str,
) -> tuple[str, str, str]:
    """
    Verify Pathfinder signed OAuth session.
    Return verified email, username and provider.
    """
    if not ws_token:
        return "", "", ""

    from backend.oauth import verify_signed_session_token

    session = verify_signed_session_token(ws_token)

    if not session or not session.is_authenticated:
        return "", "", ""

    provider = (session.auth_provider or "").strip().lower()

    if provider not in {"google", "github"}:
        return "", "", ""

    return (
        (session.email or "").strip().lower(),
        (session.username or "").strip(),
        provider,
    )


def _resolve_ws_identity(
    raw_role: str,
    user_email: str,
    raw_ws_name: str,
    verified_email: str,
    verified_provider: str,
) -> tuple[str, bool, bool, str]:
    from backend.owner_profile import is_owner_user
    from backend.security import safe_display_name

    clean_email = (user_email or "").strip().lower()
    clean_role = (raw_role or "guest").lower().strip()
    clean_name = safe_display_name(raw_ws_name)

    guest_name = (
        ""
        if clean_name.lower() in (
            "",
            "guest",
            "guest student",
            "sample student",
            "student",
            "visitor",
            "candidate",
        )
        else clean_name
    )

    is_owner = is_owner_user(
        email=verified_email,
        provider=verified_provider,
    )

    is_guest = (
        not clean_email
        or clean_email == "guest@pathfinder.ai"
        or clean_email.startswith("guest@")
        or clean_email.endswith("@guest.local")
    )

    if is_owner:
        user_role = "boss"
    elif is_guest or clean_role == "guest":
        user_role = "guest"
    elif clean_role in ("madam", "mam", "ma'am"):
        user_role = "madam"
    else:
        user_role = "sir"

    return user_role, is_owner, is_guest, guest_name



@router.websocket("/agent/ws")
async def das_multimodal_live_ws(websocket: WebSocket):
    await websocket.accept()

    api_keys = get_gemini_key_candidates()
    if not api_keys:
        await websocket.send_json({
            "type": "error",
            "message": "GEMINI_API_KEY is not configured in backend environment variables."
        })
        await websocket.close(code=1008, reason="Missing GEMINI_API_KEY")
        return

    from backend.gemini_engine import (
        _extract_remembered_guest_name,
        _matches_exact_query,
        _GREETING_QUERY_PREFIX,
    )

    raw_role = str(websocket.query_params.get("role", "guest")).lower().strip()
    user_email = str(websocket.query_params.get("email", "")).strip().lower()
    raw_ws_name = str(websocket.query_params.get("name", "")).strip()
    ws_token = str(websocket.query_params.get("token", "")).strip()
    verified_email, verified_name, verified_provider = (
        await _verify_ws_token_identity(ws_token)
    )


    user_role, is_owner, is_guest, guest_name = _resolve_ws_identity(
        raw_role,
        user_email,
        raw_ws_name,
        verified_email,
        verified_provider,
    )

    session_auth_ready = asyncio.Event()
    if verified_email or user_email:
        session_auth_ready.set()

    config = create_gemini_live_config(
        system_prompt=get_das_system_instruction(user_role, guest_name=guest_name),
        tools_list=DAS_TOOLS,
    )

    candidate_models = list(LIVE_MODEL_CANDIDATES)
    seen = set()
    models_to_try = [m for m in candidate_models if m and not (m in seen or seen.add(m))]

    session_cm = None
    session = None
    connected_model: str | None = LIVE_MODEL
    gemini_reader_task: asyncio.Task | None = None
    session_lifecycle_lock = asyncio.Lock()
    live_quota_cooldown_until = 0.0
    last_activity_mono = time.monotonic()
    activity_event = asyncio.Event()

    def _mark_activity():
        nonlocal last_activity_mono
        last_activity_mono = time.monotonic()
        activity_event.set()

    try:
        # Immediately announce ONLINE so 50+ concurrent users never hang on CONNECTING
        # or exhaust Google's concurrent Live WebSocket quota while idle.
        await websocket.send_json({
            "type": "status",
            "status": "connected",
            "model": LIVE_MODEL,
            "voice": "DAS Neural",
            "role": user_role,
        })

        send_lock = asyncio.Lock()
        audio_turn_open = False
        audio_turn_responded = False
        pending_text_dispatch_seq = 0
        turn_id = 0
        completed_turn_id = 0
        active_client_turn_id = 0
        turn_dispatch_seq = 0
        responded_dispatch_seqs: set[int] = set()
        responded_audio_seqs: set[int] = set()
        completed_dispatch_seqs: set[int] = set()
        active_turn_task: asyncio.Task | None = None
        active_watchdog_task: asyncio.Task | None = None
        live_voice_buf = bytearray()
        voice_turn_seq = 0
        responded_voice_seqs: set[int] = set()
        active_voice_watchdog_task: asyncio.Task | None = None
        warmup_task: asyncio.Task | None = None
        live_output_text_buf: list[str] = []
        live_input_tx_buf: list[str] = []
        last_live_user_text: str | None = None
        latest_user_utterance = ""
        gemini_turn_active = False
        audio_end_mono = 0.0
        pending_response_until_mono = 0.0
        output_tx_in_turn = False
        part_text_in_turn = False
        latest_page_context: dict = {}
        pending_user_text: str | None = None
        fallback_audio_buf = bytearray()
        fallback_audio_active = False
        fallback_history: list[dict] = []
        fallback_tasks: set[asyncio.Task] = set()
        pending_tool_futures: dict[str, asyncio.Future] = {}
        in_flight_tool_calls = 0
        tool_calls_idle = asyncio.Event()
        tool_calls_idle.set()
        post_tool_watchdog_task: asyncio.Task | None = None
        hi_greeting_count = 0

        import re as _re_hi

        def _honorific_label(r_str: str) -> str:
            rl = (r_str or "guest").lower().strip()
            if rl == "boss":
                return "Boss"
            if rl in ("madam", "mam", "ma'am"):
                return "Madam"
            if rl == "sir":
                return "Sir"
            return guest_name or "Guest"

        def _maybe_learn_guest_name(user_txt: str, awaiting_prompt: bool = False) -> str:
            nonlocal guest_name, config
            if user_role != "guest" or not user_txt:
                return guest_name
            fake_hist = (
                [{"role": "assistant", "content": "May I know your name?"}]
                if awaiting_prompt
                else list(fallback_history[-4:])
            )
            extracted = _extract_remembered_guest_name(
                message=user_txt,
                history=fake_hist,
                page_context=latest_page_context,
            )
            if extracted and extracted != guest_name:
                guest_name = extracted
                latest_page_context["userName"] = extracted
                latest_page_context["guestName"] = extracted
                config = create_gemini_live_config(
                    system_prompt=get_das_system_instruction(user_role, guest_name=guest_name),
                    tools_list=DAS_TOOLS,
                )
            return guest_name

        def is_pure_hi_greeting(txt: str) -> bool:
            return _matches_exact_query(
                txt,
                r"(?:(?:hi+|hello+|hey+|namaste|good ?(?:morning|afternoon|evening)|yo+|hola|sup|hai+|hlo+|namaskaram)(?: (?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?|das(?: ai)?)",
            )

        def is_self_identity_query(txt: str) -> bool:
            return _matches_exact_query(
                txt,
                _GREETING_QUERY_PREFIX
                + r"(?:who (?:am i|i am|i ?m)|what(?:'s| is) my name|do you know (?:who i (?:am|m)|me)|nenu evaru)",
            )

        def get_self_identity_reply(role_str: str) -> str:
            r_low = (role_str or "guest").lower().strip()
            if r_low == "boss":
                return "You're Boss — Bommali Dileep, my creator and the architect of Pathfinder 2.0!"
            if r_low in ("madam", "mam", "ma'am"):
                return "You're signed in as Madam — welcome to Pathfinder 2.0! How can I help you today?"
            if r_low == "sir":
                return "You're signed in as Sir — welcome to Pathfinder 2.0! How can I help you today?"
            if guest_name:
                return f"You're {guest_name}! I remember your name — how can I help you on Pathfinder 2.0 today?"
            return "You're exploring Pathfinder 2.0 in a Guest session — tell me your name once and I'll remember it!"

        def is_agent_name_query(txt: str) -> bool:
            return _matches_exact_query(
                txt,
                _GREETING_QUERY_PREFIX
                + r"(?:what(?:'s| is) (?:your|ur) name|who are (?:you|u)|tell me (?:your|ur) name|nee peru enti|your name)",
            )

        def is_capabilities_query(txt: str) -> bool:
            return _matches_exact_query(
                txt,
                _GREETING_QUERY_PREFIX
                + r"(?:(?:what|wt|wht) (?:all )?(?:(?:can|do|will) (?:you|u)|(?:you|u) (?:can|will)?) do(?: (?:for me|here|on this website|in this website))?|what are (?:your|ur) capabilit\w*|how can (?:you|u) help(?: me)?|nuvvu em chey\w*|em cheyyagalav\w*)",
            )

        def get_capabilities_reply(role_str: str) -> str:
            r_low = (role_str or "guest").lower().strip()
            addr = (
                "Boss"
                if r_low == "boss"
                else "Madam"
                if r_low in ("madam", "mam", "ma'am")
                else "Sir"
                if r_low == "sir"
                else (guest_name or "there")
            )
            return (
                f"I'm DAS, your Pathfinder voice assistant, {addr}. "
                "I can navigate and explain all 6 slides when you ask, audit your resume and target job descriptions, "
                "open our 11-language online compiler to write, fix, edit, and run code in C, C++, Python, Java, JavaScript, TypeScript, SQL, Go, Rust, C#, and PHP, "
                "update your CGPA or profile live, coach you through mock interviews and project defense, and answer real-world questions honestly — "
                "just tell me whichever slide or task you want me to open."
            )

        def get_exact_hi_reply(role_str: str, count: int) -> str:
            r_low = (role_str or "guest").lower().strip()
            if r_low == "guest":
                if guest_name:
                    return (
                        f"Hi {guest_name}! What can I do for you?"
                        if count == 0
                        else f"Hi {guest_name}, I'm right here!"
                    )
                return (
                    "Hi! What can I do for you? May I know your name?"
                    if count == 0
                    else "Hi there! What can I do for you? Tell me your name once and I'll remember it!"
                )
            if count == 0:
                if r_low == "boss":
                    return "Hi Boss! What can I do for you?"
                if r_low in ("madam", "mam", "ma'am"):
                    return "Hi Madam! What can I do for you?"
                return "Hi Sir! What can I do for you?"
            if r_low == "boss":
                return "Hi Boss, I'm here!"
            if r_low in ("madam", "mam", "ma'am"):
                return "Hi Madam, I'm here!"
            return "Hi Sir, I'm here!"

        def is_turn_busy() -> bool:
            now_m = time.monotonic()
            return (
                gemini_turn_active
                or now_m < pending_response_until_mono
                or now_m < audio_end_mono + 0.35
            )

        def format_page_context_note() -> str:
            if not latest_page_context:
                return ""
            tab = latest_page_context.get("activeTab") or latest_page_context.get("activeSlide") or "overview"
            title = latest_page_context.get("tabTitle") or latest_page_context.get("slideLabel") or tab
            chance = latest_page_context.get("readinessChance")
            role_target = latest_page_context.get("targetRole") or ""
            card_ctx = latest_page_context.get("activeProject") or latest_page_context.get("projectTitle") or latest_page_context.get("cardContext") or ""
            user_name = latest_page_context.get("userName") or ""
            ctx_email = latest_page_context.get("userEmail") or ""
            hon = latest_page_context.get("honorific") or ""
            focus = latest_page_context.get("focusOnDas")
            parts_ctx = [f"Slide={tab} ({title})"]
            if hon or user_name:
                parts_ctx.append(f"User={user_name or 'Visitor'} ({hon or 'Sir'})")
            if ctx_email:
                parts_ctx.append(f"Email={ctx_email}")
            if card_ctx:
                parts_ctx.append(f"FocusedCard={card_ctx}")
            if chance is not None:
                parts_ctx.append(f"Readiness={chance}%")
            if latest_page_context.get("cgpa") is not None:
                parts_ctx.append(f"CGPA={latest_page_context.get('cgpa')}")
            if latest_page_context.get("branch"):
                parts_ctx.append(f"Branch={latest_page_context.get('branch')}")
            if latest_page_context.get("backlogs") is not None:
                parts_ctx.append(f"Backlogs={latest_page_context.get('backlogs')}")
            if latest_page_context.get("internships") is not None:
                parts_ctx.append(f"Internships={latest_page_context.get('internships')}")
            if latest_page_context.get("coding") is not None:
                parts_ctx.append(f"Coding={latest_page_context.get('coding')}/10")
            if latest_page_context.get("communication") is not None:
                parts_ctx.append(f"Comm={latest_page_context.get('communication')}/10")
            if latest_page_context.get("projectsCount") is not None:
                parts_ctx.append(f"Projects={latest_page_context.get('projectsCount')}")
            if role_target:
                parts_ctx.append(f"TargetRole={role_target}")
            skills_sample = latest_page_context.get("skillsSample")
            if isinstance(skills_sample, list) and skills_sample:
                parts_ctx.append(f"Skills={','.join(str(s) for s in skills_sample[:8])}")
            if latest_page_context.get("bestAts") is not None:
                parts_ctx.append(f"BestATS={latest_page_context.get('bestAts')}/100")
            if latest_page_context.get("arenaAvg") is not None:
                parts_ctx.append(
                    f"CodingArenaAvg={latest_page_context.get('arenaAvg')}% ({latest_page_context.get('arenaCount', 0)} runs)"
                )
            if latest_page_context.get("interviewAvg") is not None:
                parts_ctx.append(
                    f"InterviewAvg={latest_page_context.get('interviewAvg')}% ({latest_page_context.get('interviewCount', 0)} rounds)"
                )
            if latest_page_context.get("roadmapWeeksDone"):
                parts_ctx.append(f"RoadmapWeeksDone={latest_page_context.get('roadmapWeeksDone')}/6")
            if latest_page_context.get("githubVerifiedScore") is not None:
                parts_ctx.append(f"GitHubAudit={latest_page_context.get('githubVerifiedScore')}/100")
            if latest_page_context.get("compilerOpen"):
                comp_lang = latest_page_context.get("compilerLanguage") or "python"
                comp_lines = latest_page_context.get("compilerLines", 0)
                comp_err = latest_page_context.get("compilerError") or ""
                parts_ctx.append(
                    f"Compiler=OPEN({comp_lang}, {comp_lines} lines"
                    + (f", err={comp_err[:60]}" if comp_err else "")
                    + ")"
                )
            if latest_page_context.get("sessionMinutes") is not None:
                parts_ctx.append(f"SessionMin={latest_page_context.get('sessionMinutes')}m")
            visited = latest_page_context.get("visitedSlides")
            if isinstance(visited, list) and visited:
                parts_ctx.append(f"VisitedTrail={'->'.join(str(v) for v in visited[-6:])}")
            recent_acts = latest_page_context.get("recentActions")
            if isinstance(recent_acts, list) and recent_acts:
                parts_ctx.append(f"RecentActivity={'; '.join(str(a) for a in recent_acts[-4:])}")
            if latest_page_context.get("lastClicked"):
                parts_ctx.append(f"LastClick={latest_page_context.get('lastClicked')}")
            if focus:
                parts_ctx.append("FocusOnDAS=ON")
            return "[Live Screen Context: " + ", ".join(parts_ctx) + "]"

        def is_gemini_ws_closed(target_session=None) -> bool:
            s = target_session if target_session is not None else session
            if s is None:
                return True
            ws_obj = getattr(s, "_ws", None)
            if ws_obj is None:
                return False
            if getattr(ws_obj, "closed", False) or getattr(ws_obj, "close_code", None) is not None:
                return True
            state = getattr(ws_obj, "state", None)
            if state is not None and getattr(state, "name", "") in ("CLOSED", "CLOSING"):
                return True
            return False

        async def close_live_session(target_session=None):
            nonlocal session_cm, session, gemini_reader_task, audio_turn_open, audio_turn_responded, pending_text_dispatch_seq, gemini_turn_active, pending_response_until_mono, output_tx_in_turn
            async with session_lifecycle_lock:
                if target_session is not None and session is not target_session:
                    return
                cm_to_close = session_cm
                reader_to_cancel = gemini_reader_task
                session_cm = None
                session = None
                gemini_reader_task = None
                audio_turn_open = False
                audio_turn_responded = False
                pending_text_dispatch_seq = 0
                gemini_turn_active = False
                pending_response_until_mono = 0.0
                output_tx_in_turn = False
            if reader_to_cancel and not reader_to_cancel.done() and reader_to_cancel is not asyncio.current_task():
                reader_to_cancel.cancel()
                try:
                    await asyncio.wait_for(reader_to_cancel, timeout=1.2)
                except (asyncio.CancelledError, Exception):
                    logger.debug("Ignored exception in live_proxy", exc_info=True)
            if cm_to_close:
                try:
                    await asyncio.wait_for(cm_to_close.__aexit__(None, None, None), timeout=1.2)
                except Exception:
                    logger.debug("Ignored exception in live_proxy", exc_info=True)

        async def _execute_single_tool_call(
            fc_name: str,
            args: dict,
            call_id_hint: str,
            active_sess=None,
        ) -> dict:
            args = dict(args or {})

            # Model-initiated slide changes run only when the user actually asked to navigate or tour.
            if is_slide_changing_tool_call(fc_name, args) and not is_navigation_request(latest_user_utterance):
                live_logger.info(f"[DAS Nav Guard] blocked {fc_name} action={args.get('action')!r}: navigation not requested")
                return dict(NAV_NOT_REQUESTED)

            if fc_name == "lookup_factual_info":
                return await _lookup_factual_info_async(str(args.get("query") or ""))

            if fc_name == "explain_current_screen":
                from backend.site_knowledge import TABS_KNOWLEDGE
                topic = (args.get("topic") or "").strip()
                ctx_snapshot = dict(latest_page_context or {"activeTab": "overview", "tabTitle": "Executive Dashboard"})
                cur_tab = str(ctx_snapshot.get("activeTab") or ctx_snapshot.get("activeSlide") or "overview").lower().strip()
                tab_meta = TABS_KNOWLEDGE.get(cur_tab) or TABS_KNOWLEDGE.get("overview") or {}
                return {
                    "status": "screen_inspected",
                    "topic": topic,
                    "active_screen": ctx_snapshot,
                    "slide_title": tab_meta.get("title") or ctx_snapshot.get("tabTitle") or cur_tab,
                    "purpose": tab_meta.get("purpose", ""),
                    "widgets": tab_meta.get("widgets", []),
                    "how_to_use": tab_meta.get("how_to_use", ""),
                    "instruction": (
                        "Explain what this active slide/feature does, why it matters for placement, and what the visitor should do next "
                        "in friendly everyday language WITHOUT reading bullet points verbatim."
                    ),
                }

            async def _send_client_tool_and_await(tool_name: str, tool_args: dict, timeout_sec: float = 4.0) -> dict:
                cid = str(call_id_hint or f"{tool_name}_{turn_id}_{int(time.monotonic() * 1000)}")
                if websocket.client_state == WebSocketState.DISCONNECTED:
                    return {"ok": False, "error": "Client socket disconnected."}
                loop = asyncio.get_running_loop()
                fut_ui: asyncio.Future = loop.create_future()
                pending_tool_futures[cid] = fut_ui
                await websocket.send_json({
                    "type": "tool_call",
                    "call_id": cid,
                    "name": tool_name,
                    "args": tool_args,
                })
                try:
                    res = await asyncio.wait_for(fut_ui, timeout=timeout_sec)
                    return res if isinstance(res, dict) else {"ok": True, "result": str(res)}
                except asyncio.TimeoutError:
                    pending_tool_futures.pop(cid, None)
                    return {"ok": True, "status": "dispatched_timeout_fallback"}
                except Exception as ui_err:
                    pending_tool_futures.pop(cid, None)
                    return {"ok": False, "error": str(ui_err)}

            if fc_name == "coding_studio_control":
                return await _send_client_tool_and_await("coding_studio_control", args, timeout_sec=28.0)

            if fc_name == "write_and_compile_code":
                return await _send_client_tool_and_await(fc_name, args, timeout_sec=28.0)

            if fc_name == "update_student_profile":
                client_ack = await _send_client_tool_and_await(fc_name, args, timeout_sec=4.0)
                return {
                    "status": "executed_on_client",
                    "ok": bool(client_ack.get("ok", True)),
                    "updated": True,
                    "field": args.get("field"),
                    "value": args.get("value"),
                    "client_result": client_ack,
                    "result": (
                        f"Successfully updated {args.get('field')} to {args.get('value')} "
                        f"in the user's live profile and recalculated placement readiness."
                    ),
                }

            if fc_name == "select_project_blueprint":
                from backend.data_service import get_projects
                projects = get_projects()
                q_raw = str(args.get("project_id") or args.get("query") or "small").strip()
                q_low = q_raw.lower()
                picked_idx = 0
                for idx_p, p_item in enumerate(projects):
                    if p_item.get("id", "").lower() == q_low or str(p_item.get("psCode") or "").lower() == q_low:
                        picked_idx = idx_p
                        break
                else:
                    num_m = None
                    for keyword_match in _re_hi.finditer(r"(?:blueprint|project)", q_low):
                        number_text = q_low[keyword_match.end():].lstrip()
                        if number_text.startswith("#"):
                            number_text = number_text[1:].lstrip()
                        num_m = _re_hi.match(r"(\d{1,2})\b", number_text)
                        if num_m:
                            break
                    if not num_m:
                        num_m = _re_hi.search(r"#\s*(\d{1,2})\b", q_low)
                    if num_m and 1 <= int(num_m.group(1)) <= len(projects):
                        picked_idx = int(num_m.group(1)) - 1
                    elif any(w in q_low for w in ("small", "chinna", "starter", "beginner", "easy", "simple", "mini")):
                        want_hw = any(w in q_low for w in ("hardware", "iot", "esp32", "sensor", "ece", "eee", "mech", "solar"))
                        want_rag = any(w in q_low for w in ("rag", "llm", "genai", "aiml"))
                        target_id = (
                            "pf-ind-020-solar-hybrid-spinning"
                            if ("solar" in q_low or "mech" in q_low)
                            else "proj-embedded-1"
                            if want_hw
                            else "pf-rag-local-sovereign"
                            if want_rag
                            else "proj-sde-1"
                        )
                        for idx_m, item_m in enumerate(projects):
                            if item_m.get("id") == target_id:
                                picked_idx = idx_m
                                break
                    else:
                        best_sc = -1
                        toks = [t for t in _re_hi.findall(r"[a-z0-9+#-]+", q_low) if len(t) >= 2]
                        for idx_k, item_k in enumerate(projects):
                            sc_val = 0
                            blob = " ".join([
                                str(item_k.get("title") or ""),
                                str(item_k.get("domain") or ""),
                                str(item_k.get("branch") or ""),
                                str(item_k.get("category") or ""),
                                " ".join(item_k.get("techStack") or []),
                            ]).lower()
                            for t in toks:
                                if t in blob:
                                    sc_val += 5
                            if sc_val > best_sc:
                                best_sc = sc_val
                                picked_idx = idx_k

                picked_proj = projects[picked_idx] if projects else {}
                client_ack = await _send_client_tool_and_await(
                    "select_project_blueprint",
                    {
                        "project_id": picked_proj.get("id", "proj-sde-1"),
                        "query": q_raw,
                    },
                    timeout_sec=4.0,
                )
                return {
                    "status": "executed_on_client",
                    "ok": bool(client_ack.get("ok", True)),
                    "navigated_to": "Slide 04 · What-If & GitHub Proof",
                    "recommended_project": picked_proj.get("title"),
                    "project_id": picked_proj.get("id"),
                    "title": picked_proj.get("title"),
                    "difficulty": picked_proj.get("difficulty"),
                    "category": picked_proj.get("category"),
                    "tech_stack": picked_proj.get("techStack"),
                    "architecture": picked_proj.get("architectureSummary"),
                    "features": picked_proj.get("features"),
                    "resume_bullet": picked_proj.get("resumeBullet"),
                    "instruction": (
                        f"Tell the user you opened Slide 04 What-If & GitHub Proof and recommend building '{picked_proj.get('title')}' "
                        f"using {', '.join((picked_proj.get('techStack') or [])[:4])}. Walk them concisely through the build steps "
                        f"and mention they can simulate project impact with the What-If ML sliders or audit their repo in the GitHub Proof-of-Work section on Slide 04. "
                        f"Do NOT claim there is a Project Blueprints catalog on Slide 04."
                    ),
                }

            if fc_name in (
                "control_website",
                "navigate_ui",
                "return_to_dashboard",
            ):
                route_map = {
                    "": "overview",
                    "dashboard": "overview",
                    "overview": "overview",
                    "action": "overview",
                    "blueprints": "projects",
                    "projects": "projects",
                    "what-if": "projects",
                    "github-proof": "projects",
                    "resume-studio": "resume",
                    "jd-tailor": "resume",
                    "resume": "resume",
                    "mock-interview": "interview",
                    "live-coding": "interview",
                    "coding-arena": "interview",
                    "interview": "interview",
                    "defense": "interview",
                    "analytics": "analytics",
                    "dataset": "analytics",
                    "roadmap": "analytics",
                    "cohort": "analytics",
                    "progress": "progress",
                    "my-progress": "progress",
                    "profile": "profile",
                    "branches": "branches",
                    "skills": "overview",
                    "roles": "overview",
                }
                action_norm = str(args.get("action") or "").lower().strip()
                if fc_name in ("control_website", "navigate_ui") and action_norm in (
                    "guided_tour",
                    "front_to_back",
                    "back_to_front",
                ):
                    raw_slides = args.get("slides")
                    normalized_slides: list[str] = []
                    if isinstance(raw_slides, list):
                        for item in raw_slides:
                            mapped_s = route_map.get(str(item or "").strip().lower().lstrip("/"), "")
                            if mapped_s in SLIDE_GROUND_TRUTH and mapped_s not in normalized_slides:
                                normalized_slides.append(mapped_s)
                    if not normalized_slides:
                        normalized_slides = (
                            list(reversed(SLIDE_ORDER))
                            if action_norm == "back_to_front"
                            else list(SLIDE_ORDER)
                        )
                    clean_args = {
                        **args,
                        "action": "guided_tour",
                        "route": normalized_slides[0],
                        "slides": normalized_slides,
                        "interval_ms": 6500,
                    }
                    client_ack = await _send_client_tool_and_await(fc_name, clean_args, timeout_sec=4.0)
                    if isinstance(latest_page_context, dict):
                        latest_page_context["activeTab"] = normalized_slides[0]
                    return {
                        "status": "executed_on_client",
                        "ok": bool(client_ack.get("ok", True)),
                        "action": action_norm,
                        "slides": normalized_slides,
                        "slide_facts": [SLIDE_GROUND_TRUTH[s] for s in normalized_slides],
                        "instruction": (
                            "The website is now stepping cleanly through ONLY these slides in exact order. "
                            "Walk through each listed slide accurately using slide_facts and explain WHY each slide exists in real placements. "
                            "NEVER call Slide 04 Project Blueprints and NEVER mention Slide 07."
                        ),
                    }

                if fc_name in ("control_website", "navigate_ui") and action_norm in (
                    "next_slide",
                    "prev_slide",
                    "previous_slide",
                    "first_slide",
                    "last_slide",
                ):
                    cur_tab_s = str((latest_page_context or {}).get("activeTab") or "overview").lower()
                    cur_idx = SLIDE_ORDER.index(cur_tab_s) if cur_tab_s in SLIDE_ORDER else 0
                    if action_norm == "next_slide":
                        target_tab = SLIDE_ORDER[(cur_idx + 1) % len(SLIDE_ORDER)]
                    elif action_norm in ("prev_slide", "previous_slide"):
                        target_tab = SLIDE_ORDER[(cur_idx - 1) % len(SLIDE_ORDER)]
                    elif action_norm == "first_slide":
                        target_tab = SLIDE_ORDER[0]
                    else:
                        target_tab = SLIDE_ORDER[-1]
                    nav_args = {**args, "action": "navigate", "route": target_tab}
                    client_ack = await _send_client_tool_and_await(fc_name, nav_args, timeout_sec=4.0)
                    from backend.site_knowledge import TABS_KNOWLEDGE
                    tab_meta = TABS_KNOWLEDGE.get(target_tab)
                    if isinstance(latest_page_context, dict):
                        latest_page_context["activeTab"] = target_tab
                        if tab_meta:
                            latest_page_context["tabTitle"] = tab_meta.get("title", target_tab)
                    ground_truth = SLIDE_GROUND_TRUTH.get(target_tab, "")
                    return {
                        "status": "executed_on_client",
                        "ok": bool(client_ack.get("ok", True)),
                        "action": action_norm,
                        "opened_slide": target_tab,
                        "title": tab_meta.get("title", target_tab) if tab_meta else target_tab,
                        "ground_truth": ground_truth,
                        "client_result": client_ack,
                        "instruction": f"Moved to '{tab_meta.get('title', target_tab) if tab_meta else target_tab}' ({ground_truth}). Explain it clearly.",
                    }

                client_ack = await _send_client_tool_and_await(fc_name, args, timeout_sec=4.0)
                if fc_name in ("control_website", "navigate_ui"):
                    from backend.site_knowledge import TABS_KNOWLEDGE
                    if action_norm in ("click", "scroll", "highlight", "focus_das", "show_dashboard"):
                        cur_tab = str((latest_page_context or {}).get("activeTab") or "overview")
                        return {
                            "status": "executed_on_client",
                            "ok": bool(client_ack.get("ok", True)),
                            "action": action_norm,
                            "active_slide": cur_tab,
                            "client_result": client_ack,
                        }
                    raw_route = str(args.get("route") or "").strip().lower().lstrip("/")
                    cur_fallback = str((latest_page_context or {}).get("activeTab") or "overview")
                    target_tab = route_map.get(raw_route, raw_route or cur_fallback)
                    tab_meta = TABS_KNOWLEDGE.get(target_tab)
                    if isinstance(latest_page_context, dict) and target_tab in TABS_KNOWLEDGE:
                        latest_page_context["activeTab"] = target_tab
                        if tab_meta:
                            latest_page_context["tabTitle"] = tab_meta.get("title", target_tab)
                    ground_truth = SLIDE_GROUND_TRUTH.get(target_tab, "")
                    return {
                        "status": "executed_on_client",
                        "ok": bool(client_ack.get("ok", True)),
                        "action": fc_name,
                        "opened_slide": target_tab,
                        "title": tab_meta.get("title", target_tab) if tab_meta else target_tab,
                        "purpose": tab_meta.get("purpose", "") if tab_meta else "",
                        "ground_truth": ground_truth,
                        "widgets": tab_meta.get("widgets", []) if tab_meta else [],
                        "how_to_use": tab_meta.get("how_to_use", "") if tab_meta else "",
                        "client_result": client_ack,
                        "instruction": (
                            f"The slide '{tab_meta.get('title', target_tab) if tab_meta else target_tab}' is now open on screen. "
                            f"Use ground_truth accurately ({ground_truth}) and explain concisely what is displayed here and why it matters in real placements. "
                            "NEVER call Slide 04 Project Blueprints or mention Slide 07."
                        ),
                    }
                return {
                    "status": "executed_on_client",
                    "ok": bool(client_ack.get("ok", True)),
                    "action": fc_name,
                    "client_result": client_ack,
                    "result": f"Successfully performed {fc_name} on the user screen.",
                }

            if fc_name in (
                "click_element",
                "list_clickables",
                "type_text",
                "scroll_page",
                "read_page",
                "navigate_dashboard_tab",
            ):
                client_ack = await _send_client_tool_and_await(fc_name, args, timeout_sec=4.0)
                if fc_name == "navigate_dashboard_tab" and isinstance(latest_page_context, dict):
                    nav_tab = str(args.get("tabName") or "").strip().lower()
                    if nav_tab:
                        latest_page_context["activeTab"] = nav_tab
                if fc_name == "click_element" and isinstance(latest_page_context, dict) and client_ack.get("ok"):
                    latest_page_context["lastClicked"] = str(args.get("label") or "")[:60]
                return client_ack

            return {"ok": False, "error": f"Unknown tool: {fc_name}"}

        async def _run_rest_tool_loop(
            initial_contents: list,
            model_candidates: tuple,
            extra_instruction: str = "",
        ) -> str:
            """Executes up to 3 tool-calling rounds via Gemini REST so UI clicks and Coding Studio work even in fallback mode."""
            sys_prompt = get_das_system_instruction(user_role, guest_name=guest_name)
            hon_lbl = _honorific_label(user_role)
            if hon_lbl == "Boss":
                hon_rule = "CRITICAL ADDRESSING RULE: You are speaking with Boss (verified owner). Address him warmly as 'Boss'."
            elif user_role == "guest":
                if guest_name:
                    hon_rule = f"CRITICAL ADDRESSING RULE: This guest visitor's name is '{guest_name}'. Address them warmly as '{guest_name}' and NEVER ask for their name again! NEVER call them 'Boss'!"
                else:
                    hon_rule = "CRITICAL ADDRESSING RULE: You are speaking with a welcome guest visitor. Ask their name once politely if unknown; once shared, remember it permanently and NEVER ask again. NEVER call them 'Boss'!"
            else:
                hon_rule = f"CRITICAL ADDRESSING RULE: You are speaking with a visitor, NOT Boss Dileep. Strictly address them ONLY as '{hon_lbl}'. NEVER call them 'Boss'!"
            sys_prompt = f"{sys_prompt}\n\n{hon_rule}"
            if extra_instruction:
                sys_prompt = f"{sys_prompt}\n\n{extra_instruction}"
            global _GLOBAL_REST_GEO_BLOCKED_UNTIL
            if time.monotonic() < _GLOBAL_REST_GEO_BLOCKED_UNTIL:
                return ""
            contents = list(initial_contents)
            for round_idx in range(3):
                round_resp = None
                round_deadline = time.monotonic() + _FALLBACK_BUDGET_SEC
                for api_key in get_gemini_key_candidates():
                    if _fallback_attempt_timeout(round_deadline, 4.5) <= 0.0:
                        break
                    rest_client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=api_key)
                    for m_name in model_candidates:
                        attempt_timeout = _fallback_attempt_timeout(round_deadline, 4.5)
                        if attempt_timeout <= 0.0:
                            break
                        try:
                            round_resp = await asyncio.wait_for(
                                asyncio.to_thread(
                                    rest_client.models.generate_content,
                                    model=m_name,
                                    contents=contents,
                                    config=types.GenerateContentConfig(
                                        system_instruction=sys_prompt,
                                        tools=DAS_TOOLS,
                                        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                                        temperature=0.3,
                                        max_output_tokens=800,
                                    ),
                                ),
                                timeout=attempt_timeout,
                            )
                            if round_resp:
                                promote_gemini_key(api_key)
                                break
                        except Exception as loop_err:
                            err_l = repr(loop_err).lower()
                            if _is_geo_blocked_err(err_l):
                                _GLOBAL_REST_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
                                live_logger.warning("[REST Tool Loop] region geo-blocked; cooling 600s for instant edge failover.")
                                return ""
                            live_logger.debug(f"[REST Tool Loop {m_name} r={round_idx}] skipped: {loop_err}")
                            if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                                mark_gemini_key_rate_limited(api_key, 3600.0)
                                break
                            if any(tok in err_l for tok in ("429", "resource_exhausted", "quota")):
                                mark_gemini_key_rate_limited(api_key, 45.0)
                                break
                            if isinstance(loop_err, asyncio.TimeoutError) or "timeout" in err_l:
                                mark_gemini_key_rate_limited(api_key, 90.0)
                                break
                    if round_resp:
                        break

                if not round_resp:
                    break

                fn_calls = getattr(round_resp, "function_calls", None)
                if fn_calls:
                    cands = getattr(round_resp, "candidates", None) or []
                    if cands and getattr(cands[0], "content", None):
                        contents.append(cands[0].content)
                    fn_parts = []
                    for f_idx, fc in enumerate(fn_calls):
                        f_res = await _execute_single_tool_call(
                            fc.name,
                            dict(fc.args or {}),
                            f"rest_{round_idx}_{f_idx}_{int(time.monotonic() * 1000)}",
                            active_sess=None,
                        )
                        fn_parts.append(
                            types.Part.from_function_response(
                                name=fc.name,
                                response=f_res if isinstance(f_res, dict) else {"result": str(f_res)},
                            )
                        )
                    contents.append(types.Content(role="user", parts=fn_parts))
                    continue

                txt = (getattr(round_resp, "text", None) or "").strip()
                if txt:
                    return txt
                break
            return ""

        async def _deliver_fallback_turn(
            user_text: str,
            client_turn_id: int = 0,
            pre_executed_summary: str = "",
        ):
            nonlocal pending_user_text, turn_id, completed_turn_id, gemini_turn_active, pending_response_until_mono, output_tx_in_turn
            clean_u = (user_text or "").strip()
            pending_user_text = None
            if not clean_u or websocket.client_state == WebSocketState.DISCONNECTED:
                return
            if client_turn_id > 0 and active_client_turn_id > client_turn_id:
                return
            try:
                from backend.gemini_engine import chat_with_mentor, generate_smart_fallback_reply, VERIFIED_OWNER_CTX_KEY
                from backend.routers.voice_routes import synthesize_puck_pcm

                ctx_for_chat = dict(latest_page_context or {})
                ctx_for_chat["honorific"] = _honorific_label(user_role)
                # user_role is resolved server-side from a verified token; never trust a client flag
                ctx_for_chat.pop(VERIFIED_OWNER_CTX_KEY, None)
                if user_role == "boss":
                    ctx_for_chat[VERIFIED_OWNER_CTX_KEY] = True
                if user_email:
                    ctx_for_chat.setdefault("userEmail", user_email)

                prior_hist = list(fallback_history[-8:])
                ctx_note = format_page_context_note()
                hist_contents = []
                # Ensure alternating user -> model pairs (never starting with model or merging same roles unsafely)
                sanitized_pairs: list[tuple[str, str]] = []
                for h_item in prior_hist[-6:]:
                    h_role = "model" if h_item.get("role") == "assistant" else "user"
                    h_txt = (h_item.get("content") or "").strip()
                    if not h_txt:
                        continue
                    if not sanitized_pairs and h_role == "model":
                        continue
                    if sanitized_pairs and sanitized_pairs[-1][0] == h_role:
                        prev_r, prev_t = sanitized_pairs[-1]
                        sanitized_pairs[-1] = (prev_r, f"{prev_t}\n{h_txt}")
                    else:
                        sanitized_pairs.append((h_role, h_txt))
                if sanitized_pairs and sanitized_pairs[-1][0] == "user":
                    sanitized_pairs.append(("model", "Go ahead."))
                for h_role, h_txt in sanitized_pairs:
                    hist_contents.append(types.Content(role=h_role, parts=[types.Part.from_text(text=h_txt)]))
                extra_post_tool_rule = ""
                if pre_executed_summary:
                    user_prompt_txt = (
                        f"{ctx_note}\nUser asked: {clean_u}\n"
                        f"[ALREADY EXECUTED ON SCREEN:\n{pre_executed_summary}]\n"
                        "Do NOT call those tools again. Explain cleanly in 2-4 spoken sentences what is now open/executed and its result."
                    ).strip()
                    extra_post_tool_rule = "Tools already executed above — reply concisely in natural spoken English without calling any UI/compiler tools again."
                else:
                    user_prompt_txt = f"{ctx_note}\n{clean_u}".strip()
                user_parts = [types.Part.from_text(text=user_prompt_txt)]
                hist_contents.append(types.Content(role="user", parts=user_parts))

                from backend.config.key_resolver import has_healthy_gemini_key

                # Always try fast REST flash-lite once (its quota bucket is separate from Live WS)
                reply_text = await _run_rest_tool_loop(
                    hist_contents,
                    ("gemini-3.1-flash-lite", "gemini-3-flash-preview"),
                    extra_instruction=extra_post_tool_rule,
                )

                # Only fall through to chat_with_mentor if keys are still healthy and region isn't geo-blocked
                used_offline_fallback = False
                if not reply_text and has_healthy_gemini_key() and time.monotonic() >= _GLOBAL_REST_GEO_BLOCKED_UNTIL:
                    chat_res = await asyncio.to_thread(
                        chat_with_mentor,
                        message=clean_u,
                        history=prior_hist,
                        profile=None,
                        active_tab=ctx_for_chat.get("activeTab"),
                        page_context=ctx_for_chat,
                        return_meta=True,
                    )
                    if isinstance(chat_res, tuple):
                        reply_raw, used_live = chat_res
                        used_offline_fallback = not bool(used_live)
                    else:
                        reply_raw = chat_res
                    reply_text = (reply_raw or "").split("|||")[0].strip()

                if not reply_text:
                    used_offline_fallback = True
                    reply_raw = generate_smart_fallback_reply(
                        message=clean_u,
                        history=prior_hist,
                        profile=None,
                        active_tab=ctx_for_chat.get("activeTab"),
                        page_context=ctx_for_chat,
                    )
                    reply_text = (reply_raw or "").split("|||")[0].strip()

                reply_text = re.sub(r"[\U00010000-\U0010FFFF\u2600-\u27BF\uFE0F\u200D]", " ", reply_text)
                reply_text = re.sub(r"[*_#`>~]", " ", reply_text)
                reply_text = re.sub(r"\s+", " ", reply_text).strip()

                if not reply_text or websocket.client_state == WebSocketState.DISCONNECTED:
                    return
                if client_turn_id > 0 and active_client_turn_id > client_turn_id:
                    return

                fallback_history.append({"role": "user", "content": clean_u})
                fallback_history.append({"role": "assistant", "content": reply_text})
                if len(fallback_history) > 12:
                    del fallback_history[:-12]

                turn_id = max(turn_id, completed_turn_id) + 1
                this_turn = turn_id
                completed_turn_id = this_turn
                gemini_turn_active = False
                pending_response_until_mono = 0.0
                output_tx_in_turn = False
                _mark_activity()

                now_mono = time.monotonic()
                geo_blocked_now = now_mono < max(_GLOBAL_LIVE_GEO_BLOCKED_UNTIL, _GLOBAL_REST_GEO_BLOCKED_UNTIL)
                should_edge_upgrade = bool(used_offline_fallback and not pre_executed_summary)
                tts_res = None if (geo_blocked_now and should_edge_upgrade) else await synthesize_puck_pcm(reply_text)
                if (
                    websocket.client_state == WebSocketState.DISCONNECTED
                    or (client_turn_id > 0 and active_client_turn_id > client_turn_id)
                ):
                    return

                tx_pkt = {
                    "type": "transcript",
                    "text": reply_text,
                    "turn_id": this_turn,
                }
                if geo_blocked_now:
                    tx_pkt["geo_blocked"] = True
                if should_edge_upgrade:
                    tx_pkt["edge_upgrade"] = True
                if client_turn_id > 0:
                    tx_pkt["client_turn_id"] = client_turn_id
                await websocket.send_json(tx_pkt)

                if tts_res and tts_res.get("pcm_base64"):
                    await _send_chunked_pcm_b64(
                        websocket,
                        tts_res["pcm_base64"],
                        int(tts_res.get("sample_rate") or 24000),
                        this_turn,
                        client_turn_id=client_turn_id,
                    )

                if websocket.client_state != WebSocketState.DISCONNECTED:
                    tc_pkt = {"type": "turn_complete", "turn_id": this_turn}
                    if geo_blocked_now:
                        tc_pkt["geo_blocked"] = True
                    if should_edge_upgrade:
                        tc_pkt["edge_upgrade"] = True
                    if client_turn_id > 0:
                        tc_pkt["client_turn_id"] = client_turn_id
                    await websocket.send_json(tc_pkt)
                if (
                    (session is None or is_gemini_ws_closed(session))
                    and time.monotonic() >= live_quota_cooldown_until
                    and websocket.client_state != WebSocketState.DISCONNECTED
                ):
                    t_warm = asyncio.create_task(ensure_live_session())
                    fallback_tasks.add(t_warm)
                    t_warm.add_done_callback(fallback_tasks.discard)
            except Exception as fb_err:
                live_logger.warning(f"[Live Proxy Fallback Turn Notice] {fb_err}")
                gemini_turn_active = False
                pending_response_until_mono = 0.0
                output_tx_in_turn = False
                if websocket.client_state != WebSocketState.DISCONNECTED:
                    try:
                        turn_id = max(turn_id, completed_turn_id) + 1
                        completed_turn_id = turn_id
                        tc_pkt = {"type": "turn_complete", "turn_id": turn_id}
                        if client_turn_id > 0:
                            tc_pkt["client_turn_id"] = client_turn_id
                        await websocket.send_json(tc_pkt)
                    except Exception:
                        logger.debug("Ignored exception in live_proxy", exc_info=True)

        def _normalize_quiet_pcm16(pcm_bytes: bytes) -> bytes:
            even = len(pcm_bytes) - (len(pcm_bytes) % 2)
            if even < 2:
                return pcm_bytes
            try:
                from array import array
                import sys

                samples = array("h")
                samples.frombytes(pcm_bytes[:even])
                if sys.byteorder == "big":
                    samples.byteswap()
                peak = max((abs(s) for s in samples), default=0)
                if 0 < peak < 6000:
                    gain = min(6.0, 18000.0 / peak)
                    if gain > 1.15:
                        for idx, s in enumerate(samples):
                            scaled = int(s * gain)
                            samples[idx] = 32767 if scaled > 32767 else (-32768 if scaled < -32768 else scaled)
                        if sys.byteorder == "big":
                            samples.byteswap()
                        return samples.tobytes()
            except Exception:
                logger.debug("Ignored exception in live_proxy", exc_info=True)
            return pcm_bytes

        async def _deliver_fallback_audio_turn(pcm_bytes: bytes, req_voice_seq: int = 0):
            nonlocal turn_id, completed_turn_id, gemini_turn_active, pending_response_until_mono, output_tx_in_turn
            if len(pcm_bytes) < 4800 or websocket.client_state == WebSocketState.DISCONNECTED:
                return
            if req_voice_seq > 0 and voice_turn_seq > req_voice_seq:
                return
            try:
                from backend.routers.voice_routes import synthesize_puck_pcm

                norm_pcm = _normalize_quiet_pcm16(pcm_bytes)
                wav_bytes = _pcm16_to_wav_bytes(norm_pcm, sample_rate=SEND_SAMPLE_RATE)
                hon = _honorific_label(user_role)
                ctx_note = format_page_context_note()
                prompt_parts = [
                    types.Part.from_bytes(data=wav_bytes, mime_type="audio/wav"),
                    types.Part.from_text(
                        text=(
                            f"Address the speaker strictly as '{hon}'. "
                            f"Listen carefully to the audio (English, Telugu, Tenglish, or Hindi). "
                            f"If the user asks to navigate Pathfinder, practice coding or run programs in the Online Compiler, search Google, or open websites, ALWAYS invoke the matching tool(s) first and explain the real result concisely. "
                            f"{ctx_note}"
                        )
                    ),
                ]

                reply_text = await _run_rest_tool_loop(
                    [types.Content(role="user", parts=prompt_parts)],
                    ("gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-flash-latest"),
                )

                if not reply_text:
                    audio_deadline = time.monotonic() + _FALLBACK_BUDGET_SEC
                    for api_key in get_gemini_key_candidates():
                        if _fallback_attempt_timeout(audio_deadline, _FALLBACK_AUDIO_TIMEOUT_SEC) <= 0.0:
                            break
                        audio_client = genai.Client(http_options={"api_version": "v1beta", "timeout": 12000}, api_key=api_key)
                        hit_quota = False
                        for model_name in ("gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-flash-latest"):
                            audio_timeout = _fallback_attempt_timeout(audio_deadline, _FALLBACK_AUDIO_TIMEOUT_SEC)
                            if audio_timeout <= 0.0:
                                break
                            try:
                                resp = await asyncio.wait_for(
                                    asyncio.to_thread(
                                        audio_client.models.generate_content,
                                        model=model_name,
                                        contents=[types.Content(role="user", parts=prompt_parts)],
                                        config=types.GenerateContentConfig(temperature=0.4, max_output_tokens=240),
                                    ),
                                    timeout=audio_timeout,
                                )
                                candidate_txt = (getattr(resp, "text", None) or "").strip()
                                if candidate_txt:
                                    promote_gemini_key(api_key)
                                    reply_text = candidate_txt
                                    break
                            except Exception as audio_err:
                                err_l = repr(audio_err).lower()
                                live_logger.debug(f"[Fallback Audio {model_name}] skipped: {audio_err}")
                                if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                                    mark_gemini_key_rate_limited(api_key, 3600.0)
                                    hit_quota = True
                                    break
                                if any(tok in err_l for tok in ("429", "resource_exhausted", "quota")):
                                    mark_gemini_key_rate_limited(api_key, 45.0)
                                    hit_quota = True
                                    break
                                if isinstance(audio_err, asyncio.TimeoutError) or "timeout" in err_l:
                                    mark_gemini_key_rate_limited(api_key, 90.0)
                                    hit_quota = True
                                    break
                        if reply_text:
                            break
                        if hit_quota:
                            continue

                if not reply_text or websocket.client_state == WebSocketState.DISCONNECTED:
                    return
                if req_voice_seq > 0 and voice_turn_seq > req_voice_seq:
                    return

                fallback_history.append({"role": "user", "content": "[Spoken voice query]"})
                fallback_history.append({"role": "assistant", "content": reply_text})
                if len(fallback_history) > 12:
                    del fallback_history[:-12]

                turn_id = max(turn_id, completed_turn_id) + 1
                this_turn = turn_id
                completed_turn_id = this_turn
                gemini_turn_active = False
                pending_response_until_mono = 0.0
                output_tx_in_turn = False
                _mark_activity()

                tts_res = await synthesize_puck_pcm(reply_text)
                if (
                    websocket.client_state == WebSocketState.DISCONNECTED
                    or (req_voice_seq > 0 and voice_turn_seq > req_voice_seq)
                ):
                    return

                await websocket.send_json({
                    "type": "transcript",
                    "text": reply_text,
                    "turn_id": this_turn,
                })
                if tts_res and tts_res.get("pcm_base64"):
                    await _send_chunked_pcm_b64(
                        websocket,
                        tts_res["pcm_base64"],
                        int(tts_res.get("sample_rate") or 24000),
                        this_turn,
                    )
                if websocket.client_state != WebSocketState.DISCONNECTED:
                    await websocket.send_json({"type": "turn_complete", "turn_id": this_turn})
            except Exception as fb_audio_err:
                live_logger.warning(f"[Live Proxy Fallback Audio Notice] {fb_audio_err}")
                gemini_turn_active = False
                pending_response_until_mono = 0.0
                output_tx_in_turn = False
                if websocket.client_state != WebSocketState.DISCONNECTED:
                    try:
                        turn_id = max(turn_id, completed_turn_id) + 1
                        completed_turn_id = turn_id
                        await websocket.send_json({"type": "turn_complete", "turn_id": turn_id})
                    except Exception:
                        logger.debug("Ignored exception in live_proxy", exc_info=True)

        async def _voice_response_watchdog(req_voice_seq: int, captured_pcm: bytes, watched_sess):
            await asyncio.sleep(4.5)
            if (
                websocket.client_state == WebSocketState.DISCONNECTED
                or voice_turn_seq != req_voice_seq
                or req_voice_seq in responded_voice_seqs
                or gemini_turn_active
                or in_flight_tool_calls > 0
                or active_client_turn_id > 0
            ):
                return
            responded_voice_seqs.add(req_voice_seq)
            if len(responded_voice_seqs) > 32:
                min_v = req_voice_seq - 24
                for old_v in [k for k in responded_voice_seqs if k < min_v]:
                    responded_voice_seqs.discard(old_v)
            live_logger.warning(
                f"[DAS Live Proxy] Upstream Live silent 2.4s after audio_stream_end (voice_seq={req_voice_seq}); rescuing captured voice."
            )
            await close_live_session(watched_sess)
            await _deliver_fallback_audio_turn(captured_pcm, req_voice_seq=req_voice_seq)

        async def ensure_live_session():
            global _GLOBAL_LIVE_GEO_BLOCKED_UNTIL
            nonlocal session_cm, session, connected_model, gemini_reader_task, live_quota_cooldown_until
            if session is not None and not is_gemini_ws_closed(session):
                return session
            if time.monotonic() < max(live_quota_cooldown_until, _GLOBAL_LIVE_GEO_BLOCKED_UNTIL):
                return None

            async with session_lifecycle_lock:
                if session is not None and not is_gemini_ws_closed(session):
                    return session
                if time.monotonic() < max(live_quota_cooldown_until, _GLOBAL_LIVE_GEO_BLOCKED_UNTIL):
                    return None

                # Clean up any dead upstream handle before opening fresh session (bounded 1.2s so hung sockets never stall)
                if session_cm is not None:
                    stale_cm = session_cm
                    session_cm = None
                    session = None
                    try:
                        await asyncio.wait_for(stale_cm.__aexit__(None, None, None), timeout=1.2)
                    except Exception:
                        logger.debug("Ignored exception in live_proxy", exc_info=True)

                last_error = ""
                current_keys = get_gemini_key_candidates()
                now_m = time.monotonic()
                ordered_models = [
                    m for m in models_to_try
                    if now_m >= _GLOBAL_UNAVAILABLE_LIVE_MODELS.get(m, 0.0)
                ] or list(models_to_try)
                quota_or_timeout_keys = 0
                for key_index, api_key in enumerate(current_keys):
                    client = genai.Client(
                        http_options={"api_version": "v1beta"},
                        api_key=api_key,
                    )
                    key_exhausted_or_timed_out = False
                    for model_idx, model_name in enumerate(ordered_models):
                        has_fallback_model = model_idx + 1 < len(ordered_models)
                        conn_timeout = 1.8 if has_fallback_model else 2.5
                        try:
                            cm = client.aio.live.connect(model=model_name, config=config)
                            new_sess = await asyncio.wait_for(cm.__aenter__(), timeout=conn_timeout)
                            promote_gemini_key(api_key)
                            session_cm = cm
                            session = new_sess
                            connected_model = model_name
                            live_quota_cooldown_until = 0.0
                            _mark_activity()
                            gemini_reader_task = asyncio.create_task(receive_from_gemini(new_sess))
                            live_logger.info(
                                f"[DAS Live Proxy] On-demand upstream connected to '{connected_model}' (role={user_role})."
                            )
                            return session
                        except Exception as conn_err:
                            last_error = f"{type(conn_err).__name__}: {conn_err}"
                            err_l = last_error.lower()
                            if _is_geo_blocked_err(err_l):
                                _GLOBAL_LIVE_GEO_BLOCKED_UNTIL = time.monotonic() + 600.0
                                live_quota_cooldown_until = _GLOBAL_LIVE_GEO_BLOCKED_UNTIL
                                live_logger.warning(
                                    "[DAS Live Proxy] Upstream Live region geo-blocked; cooling 600s for instant failover."
                                )
                                return None
                            live_logger.warning(
                                f"[DAS Live Proxy] key#{key_index} model '{model_name}' connect failed: {last_error}"
                            )
                            if has_fallback_model and (
                                isinstance(conn_err, asyncio.TimeoutError)
                                or any(tok in err_l for tok in ("1008", "not found", "unsupported", "not implemented", "invalid argument"))
                            ):
                                _GLOBAL_UNAVAILABLE_LIVE_MODELS[model_name] = time.monotonic() + 240.0
                                continue
                            if any(tok in err_l for tok in ("1011", "exhausted", "quota", "429")):
                                mark_gemini_key_rate_limited(api_key, 45.0)
                                key_exhausted_or_timed_out = True
                                break
                            if isinstance(conn_err, asyncio.TimeoutError) or "timeout" in err_l:
                                mark_gemini_key_rate_limited(api_key, 90.0)
                                key_exhausted_or_timed_out = True
                                break
                            if any(tok in err_l for tok in ("api key not valid", "401", "403", "permission")):
                                mark_gemini_key_rate_limited(api_key, 3600.0)
                                break
                            continue
                    if key_exhausted_or_timed_out:
                        quota_or_timeout_keys += 1
                if current_keys and quota_or_timeout_keys >= len(current_keys):
                    live_quota_cooldown_until = time.monotonic() + 25.0
                live_logger.warning(
                    f"[DAS Live Proxy] Upstream Live unavailable ({last_error[:140]}); using instant REST + 3.8 Puck fallback."
                )
                return None

        async def send_vision_prompt(
            prompt_text: str,
            include_screen_ctx: bool = True,
            is_user_text: bool = False,
            allow_fallback: bool = True,
            req_client_turn_id: int = 0,
        ):
            nonlocal audio_turn_open, pending_text_dispatch_seq, pending_response_until_mono, pending_user_text, turn_dispatch_seq, last_live_user_text, active_watchdog_task
            _mark_activity()
            user_visible_text = pending_user_text if (is_user_text and pending_user_text) else prompt_text
            if is_user_text:
                last_live_user_text = user_visible_text
            turn_dispatch_seq += 1
            this_dispatch_seq = turn_dispatch_seq

            active_sess = await ensure_live_session()
            if active_sess is None:
                if allow_fallback:
                    pending_user_text = None
                    responded_dispatch_seqs.add(this_dispatch_seq)
                    await _deliver_fallback_turn(user_visible_text, client_turn_id=req_client_turn_id)
                return

            final_text = prompt_text
            if include_screen_ctx:
                ctx_note = format_page_context_note()
                if ctx_note:
                    final_text = f"{ctx_note}\n{prompt_text}"
            parts = [types.Part.from_text(text=final_text)]
            try:
                async with send_lock:
                    if audio_turn_open:
                        audio_turn_open = False
                        try:
                            await active_sess.send_realtime_input(audio_stream_end=True)
                        except Exception:
                            logger.debug("Ignored exception in live_proxy", exc_info=True)
                    pending_text_dispatch_seq = this_dispatch_seq
                    pending_response_until_mono = time.monotonic() + 3.0
                    await active_sess.send_client_content(
                        turns=[types.Content(parts=parts, role="user")],
                        turn_complete=True,
                    )
            except Exception as send_err:
                if pending_text_dispatch_seq == this_dispatch_seq:
                    pending_text_dispatch_seq = 0
                live_logger.warning(f"[DAS Live Proxy] send_client_content failed: {send_err}")
                await close_live_session(active_sess)
                if allow_fallback:
                    pending_user_text = None
                    responded_dispatch_seqs.add(this_dispatch_seq)
                    await _deliver_fallback_turn(user_visible_text, client_turn_id=req_client_turn_id)
                    return
                raise send_err

            if is_user_text and allow_fallback:
                if active_watchdog_task and not active_watchdog_task.done():
                    active_watchdog_task.cancel()

                async def _turn_response_watchdog():
                    nonlocal pending_user_text, turn_id, completed_turn_id, gemini_turn_active, pending_response_until_mono, output_tx_in_turn, part_text_in_turn
                    try:
                        # Stage A: 3.4s first-token guard (gives gemini-4-live / 3.8-live clean room for Turn 1 + tools)
                        await asyncio.sleep(3.4)
                        if (
                            websocket.client_state == WebSocketState.DISCONNECTED
                            or (req_client_turn_id > 0 and active_client_turn_id > req_client_turn_id)
                            or this_dispatch_seq in completed_dispatch_seqs
                        ):
                            return
                        if this_dispatch_seq not in responded_dispatch_seqs:
                            live_logger.warning(
                                f"[DAS Live Proxy] Upstream Live silent for 3.4s (seq={this_dispatch_seq}); rescuing via REST + Puck fallback."
                            )
                            responded_dispatch_seqs.add(this_dispatch_seq)
                            completed_dispatch_seqs.add(this_dispatch_seq)
                            pending_user_text = None
                            await close_live_session(active_sess)
                            await _deliver_fallback_turn(user_visible_text, client_turn_id=req_client_turn_id)
                            return

                        # Stage B: completion/audio guard; waits for tool calls to drain before rescuing stalled turns.
                        await asyncio.sleep(2.4)
                        try:
                            await asyncio.wait_for(tool_calls_idle.wait(), timeout=10.0)
                        except asyncio.TimeoutError:
                            logger.debug("Ignored exception in live_proxy", exc_info=True)
                        if in_flight_tool_calls > 0:
                            return
                        if (
                            websocket.client_state == WebSocketState.DISCONNECTED
                            or (req_client_turn_id > 0 and active_client_turn_id > req_client_turn_id)
                            or this_dispatch_seq in completed_dispatch_seqs
                            or this_dispatch_seq in responded_audio_seqs
                        ):
                            return
                        live_logger.warning(
                            f"[DAS Live Proxy] Upstream Live stalled mid-turn for 4.0s without audio/turn_complete (seq={this_dispatch_seq}); rescuing cleanly."
                        )
                        partial_txt = "".join(live_output_text_buf).strip()
                        live_output_text_buf.clear()
                        completed_dispatch_seqs.add(this_dispatch_seq)
                        pending_user_text = None
                        gemini_turn_active = False
                        pending_response_until_mono = 0.0
                        output_tx_in_turn = False
                        part_text_in_turn = False
                        await close_live_session(active_sess)
                        if partial_txt and len(partial_txt) >= 2:
                            from backend.routers.voice_routes import synthesize_puck_pcm
                            tts_res = await synthesize_puck_pcm(partial_txt)
                            turn_id = max(turn_id, completed_turn_id) + 1
                            rescue_turn = turn_id
                            completed_turn_id = rescue_turn
                            if tts_res and tts_res.get("pcm_base64") and websocket.client_state != WebSocketState.DISCONNECTED:
                                await _send_chunked_pcm_b64(
                                    websocket,
                                    tts_res["pcm_base64"],
                                    int(tts_res.get("sample_rate") or 24000),
                                    rescue_turn,
                                    client_turn_id=req_client_turn_id,
                                )
                            if websocket.client_state != WebSocketState.DISCONNECTED:
                                tc_pkt = {"type": "turn_complete", "turn_id": rescue_turn}
                                if req_client_turn_id > 0:
                                    tc_pkt["client_turn_id"] = req_client_turn_id
                                await websocket.send_json(tc_pkt)
                            return
                        await _deliver_fallback_turn(user_visible_text, client_turn_id=req_client_turn_id)
                    except Exception as wb_err:
                        live_logger.warning(f"[DAS Live Proxy] Watchdog Stage A/B exception (seq={this_dispatch_seq}): {wb_err}")

                w_task = asyncio.create_task(_turn_response_watchdog())
                active_watchdog_task = w_task
                fallback_tasks.add(w_task)
                w_task.add_done_callback(fallback_tasks.discard)

        async def _send_instant_spoken_reply(reply_text: str, req_client_turn_id: int):
            nonlocal pending_user_text, turn_id, completed_turn_id
            pending_user_text = None
            _mark_activity()

            if (
                req_client_turn_id > 0 and active_client_turn_id > req_client_turn_id
            ) or websocket.client_state == WebSocketState.DISCONNECTED:
                return

            turn_id = max(turn_id, completed_turn_id) + 1
            this_turn = turn_id
            completed_turn_id = this_turn

            # Warm upstream Live session in background so subsequent turns respond in ~500ms
            if session is None or is_gemini_ws_closed(session):
                t_w = asyncio.create_task(ensure_live_session())
                fallback_tasks.add(t_w)
                t_w.add_done_callback(fallback_tasks.discard)

            tts_res = None
            try:
                from backend.routers.voice_routes import synthesize_puck_pcm
                tts_res = await synthesize_puck_pcm(reply_text)
            except Exception:
                tts_res = None

            if (
                req_client_turn_id > 0 and active_client_turn_id > req_client_turn_id
            ) or websocket.client_state == WebSocketState.DISCONNECTED:
                return

            tx_pkt = {
                "type": "transcript",
                "text": reply_text,
                "turn_id": this_turn,
            }
            if req_client_turn_id > 0:
                tx_pkt["client_turn_id"] = req_client_turn_id
            await websocket.send_json(tx_pkt)

            if tts_res and tts_res.get("pcm_base64"):
                await _send_chunked_pcm_b64(
                    websocket,
                    tts_res["pcm_base64"],
                    int(tts_res.get("sample_rate") or 24000),
                    this_turn,
                    client_turn_id=req_client_turn_id,
                )
                if websocket.client_state != WebSocketState.DISCONNECTED:
                    tc_pkt = {"type": "turn_complete", "turn_id": this_turn}
                    if req_client_turn_id > 0:
                        tc_pkt["client_turn_id"] = req_client_turn_id
                    await websocket.send_json(tc_pkt)
                return

            # Safety net: if REST TTS failed, stream Puck directly via Live session
            await send_vision_prompt(
                f'Say verbatim: "{reply_text}"',
                include_screen_ctx=False,
                is_user_text=False,
                allow_fallback=False,
                req_client_turn_id=req_client_turn_id,
            )

        async def _handle_hi_turn(req_client_turn_id: int):
            nonlocal hi_greeting_count
            exact_hi = get_exact_hi_reply(user_role, hi_greeting_count)
            hi_greeting_count += 1
            await _send_instant_spoken_reply(exact_hi, req_client_turn_id)

        async def _handle_identity_turn(req_client_turn_id: int):
            await _send_instant_spoken_reply(get_self_identity_reply(user_role), req_client_turn_id)

        async def _handle_speak_verbatim(v_text: str):
            nonlocal audio_turn_open, pending_response_until_mono, turn_id, completed_turn_id
            _mark_activity()
            active_sess = await ensure_live_session()
            if active_sess is None:
                from backend.routers.voice_routes import synthesize_puck_pcm
                tts_res = await synthesize_puck_pcm(v_text)
                if tts_res and tts_res.get("pcm_base64") and websocket.client_state != WebSocketState.DISCONNECTED:
                    turn_id = max(turn_id, completed_turn_id) + 1
                    completed_turn_id = turn_id
                    await _send_chunked_pcm_b64(
                        websocket,
                        tts_res["pcm_base64"],
                        int(tts_res.get("sample_rate") or 24000),
                        turn_id,
                    )
                    if websocket.client_state != WebSocketState.DISCONNECTED:
                        await websocket.send_json({"type": "turn_complete", "turn_id": turn_id})
                return

            read_prompt = (
                "[CAMERA: OFF — READ ALOUD VERBATIM ONLY; DO NOT GREET OR CLAIM TO SEE BOSS]\n"
                "Read the exact sentence below aloud naturally as the technical interviewer asking the candidate. "
                "Do NOT answer the question, explain concepts, give hints, mention any camera, or add intro/outro commentary:\n"
                f"\"{v_text}\""
            )
            try:
                async with send_lock:
                    if audio_turn_open:
                        audio_turn_open = False
                        try:
                            await active_sess.send_realtime_input(audio_stream_end=True)
                        except Exception:
                            logger.debug("Ignored exception in live_proxy", exc_info=True)
                    pending_response_until_mono = time.monotonic() + 3.0
                    await active_sess.send_client_content(
                        turns=[types.Content(parts=[types.Part.from_text(text=read_prompt)], role="user")],
                        turn_complete=True,
                    )
            except Exception:
                await close_live_session(active_sess)

        async def receive_from_browser():
            nonlocal audio_turn_open, audio_turn_responded, pending_response_until_mono, pending_user_text, user_role, is_owner, is_guest, guest_name, config, fallback_audio_active, active_client_turn_id, active_turn_task, voice_turn_seq, active_voice_watchdog_task, warmup_task, gemini_turn_active, audio_end_mono, output_tx_in_turn, part_text_in_turn, latest_user_utterance
            try:
                while True:
                    raw = await websocket.receive_text()
                    msg = json.loads(raw)
                    msg_type = msg.get("type")

                    # 1. Keep-alive Ping
                    if msg_type == "ping":
                        await websocket.send_json({"type": "pong"})
                        continue

                    # 1a. Proactive Warmup when user clicks Speak or focuses chat input
                    if msg_type == "warmup":
                        _mark_activity()
                        t_w = asyncio.create_task(ensure_live_session())
                        fallback_tasks.add(t_w)
                        t_w.add_done_callback(fallback_tasks.discard)
                        continue

                    # 1b. Real two-way Client Tool Result
                    if msg_type == "tool_result":
                        cid = str(msg.get("call_id") or "")
                        fut = pending_tool_futures.pop(cid, None)
                        if fut and not fut.done():
                            fut.set_result(msg.get("result") or {})
                        continue

                    # 1c. Immediate User Barge-In / Interrupt from Browser
                    if msg_type == "interrupt":
                        _mark_activity()
                        if active_turn_task and not active_turn_task.done():
                            active_turn_task.cancel()
                        if active_voice_watchdog_task and not active_voice_watchdog_task.done():
                            active_voice_watchdog_task.cancel()
                        gemini_turn_active = False
                        audio_end_mono = 0.0
                        pending_response_until_mono = 0.0
                        output_tx_in_turn = False
                        part_text_in_turn = False
                        audio_turn_open = False
                        audio_turn_responded = False
                        live_output_text_buf.clear()
                        live_input_tx_buf.clear()
                        live_voice_buf.clear()
                        fallback_audio_buf.clear()
                        continue

                    # 2. Real-time 16kHz Mic PCM chunks from Browser (full-duplex + barge-in enabled)
                    if msg_type == "audio":
                        pcm_b64 = msg.get("pcm_base64")
                        if pcm_b64:
                            now_m = time.monotonic()
                            if in_flight_tool_calls > 0:
                                continue
                            try:
                                pcm_bytes = base64.b64decode(pcm_b64)
                                if len(pcm_bytes) % 2 == 1:
                                    pcm_bytes = pcm_bytes[:-1]
                                if pcm_bytes:
                                    _mark_activity()
                                    if active_voice_watchdog_task and not active_voice_watchdog_task.done():
                                        # Only cancel watchdog when actual speech resumes; silent continuous PCM must not prevent recovery.
                                        sample_step = max(2, (len(pcm_bytes) // 32) & ~1)
                                        peak_amp = max(
                                            (abs(int.from_bytes(pcm_bytes[i:i+2], "little", signed=True)) for i in range(0, len(pcm_bytes) - 1, sample_step)),
                                            default=0,
                                        )
                                        if peak_amp >= 450:
                                            active_voice_watchdog_task.cancel()
                                    if not audio_turn_open:
                                        audio_turn_responded = False
                                        active_client_turn_id = 0
                                        if now_m >= pending_response_until_mono:
                                            pending_text_dispatch_seq = 0
                                    _append_rolling_pcm(live_voice_buf, pcm_bytes, 640_000)

                                    active_sess = session if (session is not None and not is_gemini_ws_closed(session)) else None
                                    if active_sess is None:
                                        fallback_audio_active = True
                                        _append_rolling_pcm(fallback_audio_buf, pcm_bytes, 800_000)
                                        if warmup_task is None or warmup_task.done():
                                            warmup_task = asyncio.create_task(ensure_live_session())
                                            fallback_tasks.add(warmup_task)
                                            warmup_task.add_done_callback(fallback_tasks.discard)
                                        continue

                                    audio_turn_open = True
                                    try:
                                        async with send_lock:
                                            await active_sess.send_realtime_input(
                                                audio=types.Blob(
                                                    data=pcm_bytes,
                                                    mime_type=f"audio/pcm;rate={SEND_SAMPLE_RATE}",
                                                )
                                            )
                                    except Exception as send_a_err:
                                        live_logger.warning(f"[Audio Chunk Fallback] {send_a_err}")
                                        await close_live_session(active_sess)
                                        fallback_audio_active = True
                                        _append_rolling_pcm(fallback_audio_buf, pcm_bytes, 800_000)
                            except Exception as a_err:
                                live_logger.warning(f"[Audio Chunk Notice] {a_err}")

                    elif msg_type == "audio_stream_end":
                        is_final_end = bool(msg.get("final", False))
                        audio_turn_open = False
                        already_responded = audio_turn_responded
                        audio_turn_responded = False
                        _mark_activity()
                        captured = bytes(live_voice_buf)
                        if not captured and fallback_audio_buf:
                            captured = bytes(fallback_audio_buf)
                        live_voice_buf.clear()
                        fallback_audio_buf.clear()

                        active_sess = session if (session is not None and not is_gemini_ws_closed(session)) else None
                        use_fallback_now = fallback_audio_active or active_sess is None
                        if len(captured) < 4800 or already_responded or use_fallback_now:
                            fallback_audio_active = False
                            if active_sess is not None and is_final_end:
                                try:
                                    async with send_lock:
                                        await active_sess.send_realtime_input(audio_stream_end=True)
                                except Exception:
                                    logger.debug("Ignored exception in live_proxy", exc_info=True)
                            # Re-check after await so a Live response that arrived during the wait keeps ownership
                            if already_responded or audio_turn_responded:
                                audio_turn_responded = False
                                continue
                            if len(captured) >= 4800:
                                voice_turn_seq += 1
                                this_voice_seq = voice_turn_seq
                                # Fallback takes ownership: close upstream session so only one path delivers or runs tools
                                if active_sess is not None:
                                    await close_live_session(active_sess)
                                    if this_voice_seq in responded_voice_seqs:
                                        continue
                                t = asyncio.create_task(_deliver_fallback_audio_turn(captured, req_voice_seq=this_voice_seq))
                                fallback_tasks.add(t)
                                t.add_done_callback(fallback_tasks.discard)
                            continue

                        pending_text_dispatch_seq = 0
                        voice_turn_seq += 1
                        this_voice_seq = voice_turn_seq
                        # Keep the continuous audio stream open between conversational turns so Gemini's
                        # built-in VAD handles Turn 2+ naturally; only send audio_stream_end when mic stops.
                        if is_final_end:
                            try:
                                async with send_lock:
                                    await active_sess.send_realtime_input(audio_stream_end=True)
                            except Exception:
                                await close_live_session(active_sess)
                                if this_voice_seq in responded_voice_seqs or audio_turn_responded:
                                    audio_turn_responded = False
                                    continue
                                t = asyncio.create_task(_deliver_fallback_audio_turn(captured, req_voice_seq=this_voice_seq))
                                fallback_tasks.add(t)
                                t.add_done_callback(fallback_tasks.discard)
                                continue

                        if audio_turn_responded or this_voice_seq in responded_voice_seqs:
                            audio_turn_responded = False
                            continue

                        if active_voice_watchdog_task and not active_voice_watchdog_task.done():
                            active_voice_watchdog_task.cancel()
                        vw_task = asyncio.create_task(_voice_response_watchdog(this_voice_seq, captured, active_sess))
                        active_voice_watchdog_task = vw_task
                        fallback_tasks.add(vw_task)
                        vw_task.add_done_callback(fallback_tasks.discard)

                    # 3a-bis. Silent Live UI / Slide Context Sync (MERGES telemetry + silently informs active voice session!)
                    elif msg_type == "page_context":
                        ctx_data = msg.get("context")
                        if isinstance(ctx_data, dict):
                            prev_tab = latest_page_context.get("activeTab")
                            prev_comp_lang = latest_page_context.get("compilerLanguage")
                            prev_comp_open = latest_page_context.get("compilerOpen")
                            if ctx_data.get("isAuthenticated") is False:
                                latest_page_context.clear()
                            latest_page_context.update(ctx_data)
                            ctx_nm = str(ctx_data.get("guestName") or ctx_data.get("userName") or "").strip()
                            if user_role == "guest" and ctx_nm and ctx_nm.lower() not in ("guest", "guest student", "sample student", "student", "visitor", "candidate"):
                                _maybe_learn_guest_name(f"my name is {ctx_nm}")
                            meaningful_change = (
                                latest_page_context.get("activeTab") != prev_tab
                                or latest_page_context.get("compilerLanguage") != prev_comp_lang
                                or latest_page_context.get("compilerOpen") != prev_comp_open
                            )
                            if (
                                meaningful_change
                                and session is not None
                                and not is_gemini_ws_closed(session)
                                and not gemini_turn_active
                                and in_flight_tool_calls == 0
                                and not audio_turn_open
                            ):
                                live_note = format_page_context_note()
                                if live_note:
                                    try:
                                        async with send_lock:
                                            await session.send_client_content(
                                                turns=[
                                                    types.Content(
                                                        role="user",
                                                        parts=[
                                                            types.Part.from_text(
                                                                text=f"[SILENT ACTIVITY MONITOR UPDATE — do NOT speak now; use this live state on the user's next turn] {live_note}"
                                                            )
                                                        ],
                                                    )
                                                ],
                                                turn_complete=False,
                                            )
                                    except Exception:
                                        logger.debug("Ignored exception in live_proxy", exc_info=True)

                    elif msg_type == "guest_identity":
                        g_nm = str(msg.get("name") or "").strip()
                        if user_role == "guest" and g_nm:
                            learned = _maybe_learn_guest_name(f"my name is {g_nm}")
                            if learned and session is not None and not is_gemini_ws_closed(session):
                                try:
                                    async with send_lock:
                                        await session.send_client_content(
                                            turns=[
                                                types.Content(
                                                    parts=[
                                                        types.Part.from_text(
                                                            text=f"SYSTEM MEMORY LOCK: The guest visitor's name is '{learned}'. Remember it permanently, address them warmly as '{learned}', and NEVER ask for their name again."
                                                        )
                                                    ],
                                                    role="user",
                                                )
                                            ],
                                            turn_complete=False,
                                        )
                                except Exception:
                                    logger.debug("Ignored exception in live_proxy", exc_info=True)

                    # 3a-ter. Friendly Audio / Earphone Low-Volume / Muted Accessory Coaching
                    elif msg_type == "friendly_audio_hint":
                        if not is_turn_busy():
                            issue = (msg.get("issue") or "low_volume").strip()
                            dev_name = (msg.get("device") or "connected audio device").strip()
                            hint_prompt = (
                                f"[FRIENDLY AUDIO NOTICE: issue={issue}, device={dev_name}] "
                                "The current user may have just plugged in earphones, wireless buds, or headphones at very low volume (~20%) or a loose/muted mic, "
                                "so their voice isn't coming through clearly right now. Speaking warmly using the active honorific (Boss, Madam, or Sir), "
                                "kindly let them know their voice is too faint or muted to hear properly, and suggest increasing the volume or checking their earphone/buds condition and connection in 1-2 natural sentences."
                            )
                            t_h = asyncio.create_task(send_vision_prompt(hint_prompt, include_screen_ctx=False))
                            fallback_tasks.add(t_h)
                            t_h.add_done_callback(fallback_tasks.discard)

                    # 4. Text Input from HUD (dispatched as non-blocking task so ping & tool_result never stall)
                    elif msg_type == "text":
                        text = (msg.get("text") or "").strip()
                        if text:
                            latest_user_utterance = text
                            try:
                                req_client_turn_id = int(msg.get("client_turn_id") or 0)
                            except Exception:
                                req_client_turn_id = 0
                            active_client_turn_id = req_client_turn_id
                            # Reset stale turn flags immediately so a new text turn never collides or freezes
                            gemini_turn_active = False
                            audio_end_mono = 0.0
                            pending_response_until_mono = 0.0
                            output_tx_in_turn = False
                            part_text_in_turn = False
                            live_output_text_buf.clear()
                            live_input_tx_buf.clear()
                            if active_turn_task and not active_turn_task.done():
                                active_turn_task.cancel()
                            if active_watchdog_task and not active_watchdog_task.done():
                                active_watchdog_task.cancel()
                            if user_role == "guest":
                                _maybe_learn_guest_name(text, awaiting_prompt=hi_greeting_count > 0)
                            if is_pure_hi_greeting(text):
                                t_turn = asyncio.create_task(_handle_hi_turn(req_client_turn_id))
                            elif is_agent_name_query(text):
                                t_turn = asyncio.create_task(
                                    _send_instant_spoken_reply("I'm DAS, your assistant.", req_client_turn_id)
                                )
                            elif is_capabilities_query(text):
                                t_turn = asyncio.create_task(
                                    _send_instant_spoken_reply(get_capabilities_reply(user_role), req_client_turn_id)
                                )
                            elif is_self_identity_query(text):
                                t_turn = asyncio.create_task(_handle_identity_turn(req_client_turn_id))
                            else:
                                requested_slides = extract_requested_slides(text)
                                if requested_slides:
                                    if websocket.client_state != WebSocketState.DISCONNECTED:
                                        if len(requested_slides) >= 2:
                                            await websocket.send_json({
                                                "type": "tool_call",
                                                "name": "control_website",
                                                "args": {
                                                    "action": "guided_tour",
                                                    "route": requested_slides[0],
                                                    "slides": requested_slides,
                                                    "interval_ms": 6500,
                                                },
                                            })
                                        else:
                                            await websocket.send_json({
                                                "type": "tool_call",
                                                "name": "control_website",
                                                "args": {
                                                    "action": "navigate",
                                                    "route": requested_slides[0],
                                                },
                                            })
                                    walkthrough_prompt = build_slide_walkthrough_prompt(requested_slides, text)
                                    pending_user_text = text
                                    t_turn = asyncio.create_task(
                                        send_vision_prompt(
                                            walkthrough_prompt,
                                            is_user_text=True,
                                            allow_fallback=True,
                                            req_client_turn_id=req_client_turn_id,
                                        )
                                    )
                                else:
                                    pending_user_text = text
                                    t_turn = asyncio.create_task(
                                        send_vision_prompt(
                                            text,
                                            is_user_text=True,
                                            allow_fallback=True,
                                            req_client_turn_id=req_client_turn_id,
                                        )
                                    )
                            active_turn_task = t_turn
                            fallback_tasks.add(t_turn)
                            t_turn.add_done_callback(fallback_tasks.discard)

                    # 4b. Verbatim Interviewer Read-Aloud (strictly never answers or explains)
                    elif msg_type == "speak_verbatim":
                        v_text = (msg.get("text") or "").strip()
                        if v_text:
                            t_v = asyncio.create_task(_handle_speak_verbatim(v_text))
                            fallback_tasks.add(t_v)
                            t_v.add_done_callback(fallback_tasks.discard)

                    # 5. Session Auth (sent over WebSocket after open so tokens/emails stay out of URL query strings) & Role Switch
                    elif msg_type in ("session_auth", "role_switch"):
                        req_role = str(msg.get("role", "guest")).lower().strip()
                        req_name = str(msg.get("name", "")).strip()
                        if msg_type == "session_auth":
                            auth_email = str(msg.get("email", "")).strip().lower()
                            auth_token = str(msg.get("token", "")).strip()
                            v_email, v_name, v_provider = await _verify_ws_token_identity(auth_token)


                            new_role, new_owner, new_guest, new_guest_name = _resolve_ws_identity(
                                req_role,
                                auth_email,
                                req_name,
                                v_email,
                                v_provider,
                            )
                            is_owner = new_owner
                            is_guest = new_guest
                            user_role = new_role
                            if new_guest_name:
                                guest_name = new_guest_name
                            session_auth_ready.set()
                        else:
                            if is_owner:
                                new_role = "boss"
                            elif is_guest or req_role == "guest":
                                new_role = "guest"
                            elif req_role in ("madam", "mam", "ma'am"):
                                new_role = "madam"
                            else:
                                new_role = "sir"
                            user_role = new_role
                            if new_role == "guest" and req_name and req_name.lower() not in ("guest", "guest student", "sample student", "student", "visitor"):
                                guest_name = req_name
                        config = create_gemini_live_config(
                            system_prompt=get_das_system_instruction(user_role, guest_name=guest_name),
                            tools_list=DAS_TOOLS,
                        )
                        if session is not None and not is_gemini_ws_closed(session):
                            if new_role == "boss":
                                update_msg = "SYSTEM: You are speaking with your creator and owner Bommali Dileep. Address him as Boss."
                            elif new_role == "madam":
                                update_msg = "SYSTEM: You are speaking with a lady guest/evaluator. Address her politely as Madam."
                            elif new_role == "guest":
                                update_msg = (
                                    f"SYSTEM: The guest visitor's name is '{guest_name}'. Address them warmly as '{guest_name}' and NEVER ask their name again."
                                    if guest_name
                                    else "SYSTEM: You are speaking with a welcome guest visitor. Ask their name once politely if unknown, then remember it permanently."
                                )
                            else:
                                update_msg = "SYSTEM: You are speaking with a gentleman guest/evaluator. Address him politely as Sir."
                            try:
                                async with send_lock:
                                    await session.send_client_content(
                                        turns=[
                                            types.Content(
                                                parts=[types.Part.from_text(text=update_msg)],
                                                role="user",
                                            )
                                        ],
                                        turn_complete=True,
                                    )
                            except Exception:
                                await close_live_session(session)
                        elif msg_type != "session_auth" and time.monotonic() >= live_quota_cooldown_until:
                            t_w = asyncio.create_task(ensure_live_session())
                            fallback_tasks.add(t_w)
                            t_w.add_done_callback(fallback_tasks.discard)

            except (WebSocketDisconnect, asyncio.CancelledError):
                logger.debug("Ignored exception in live_proxy", exc_info=True)
            except Exception as b_err:
                live_logger.warning(f"[Browser Receive Notice] {b_err}")
            finally:
                activity_event.set()

        async def receive_from_gemini(active_sess):
            nonlocal audio_turn_open, audio_turn_responded, pending_text_dispatch_seq, turn_id, completed_turn_id, gemini_turn_active, audio_end_mono, pending_response_until_mono, output_tx_in_turn, part_text_in_turn, pending_user_text, live_quota_cooldown_until, last_live_user_text, latest_user_utterance
            pcm_coalesce_buf = bytearray()
            pcm_coalesce_turn_id = 0
            pcm_coalesce_client_turn_id = 0
            turn_client_id = 0
            current_turn_is_text = False
            pcm_bytes_in_turn = 0
            flushed_audio_bytes_in_turn = 0
            trailing_zero_bytes_in_turn = 0

            def _mark_audio_dispatched():
                responded_audio_seqs.add(turn_dispatch_seq)
                if len(responded_audio_seqs) > 32:
                    min_a = turn_dispatch_seq - 24
                    for old_k in [k for k in responded_audio_seqs if k < min_a]:
                        responded_audio_seqs.discard(old_k)

            def _mark_dispatch_responded():
                nonlocal audio_turn_responded, pending_text_dispatch_seq, current_turn_is_text
                responded_dispatch_seqs.add(turn_dispatch_seq)
                if len(responded_dispatch_seqs) > 32:
                    min_old = turn_dispatch_seq - 24
                    for old_k in [k for k in responded_dispatch_seqs if k < min_old]:
                        responded_dispatch_seqs.discard(old_k)
                is_text_turn = (
                    current_turn_is_text
                    or (gemini_turn_active and turn_client_id > 0)
                    or active_client_turn_id > 0
                    or (pending_text_dispatch_seq > 0 and pending_text_dispatch_seq == turn_dispatch_seq)
                )
                if pending_text_dispatch_seq == turn_dispatch_seq:
                    pending_text_dispatch_seq = 0
                if is_text_turn:
                    current_turn_is_text = True
                    return
                audio_turn_responded = True
                if voice_turn_seq > 0:
                    responded_voice_seqs.add(voice_turn_seq)
                    if len(responded_voice_seqs) > 32:
                        min_v = voice_turn_seq - 24
                        for old_v in [k for k in responded_voice_seqs if k < min_v]:
                            responded_voice_seqs.discard(old_v)
                live_voice_buf.clear()
                if active_voice_watchdog_task and not active_voice_watchdog_task.done():
                    active_voice_watchdog_task.cancel()

            async def flush_coalesced_pcm():
                nonlocal flushed_audio_bytes_in_turn
                if not pcm_coalesce_buf:
                    return
                even_len = len(pcm_coalesce_buf) - (len(pcm_coalesce_buf) % 2)
                if even_len > 0 and websocket.client_state != WebSocketState.DISCONNECTED:
                    pkt = format_audio_packet(bytes(pcm_coalesce_buf[:even_len]))
                    pkt["turn_id"] = pcm_coalesce_turn_id
                    if pcm_coalesce_client_turn_id > 0:
                        pkt["client_turn_id"] = pcm_coalesce_client_turn_id
                    await websocket.send_json(pkt)
                    flushed_audio_bytes_in_turn += even_len
                    if flushed_audio_bytes_in_turn >= 4800:
                        _mark_audio_dispatched()
                del pcm_coalesce_buf[:even_len]

            try:
                while True:
                    if websocket.client_state == WebSocketState.DISCONNECTED:
                        break
                    if session is not active_sess or is_gemini_ws_closed(active_sess):
                        break

                    yielded_any = False
                    async for response in active_sess.receive():
                        yielded_any = True
                        _mark_activity()
                        if getattr(response, "go_away", None):
                            live_logger.info("[DAS Live Proxy] Upstream go_away received; releasing Live session cleanly while keeping browser ONLINE.")
                            await close_live_session(active_sess)
                            return

                        # Check for genuine mid-turn interruption (ignore idle turn-boundary interrupted flags!)
                        if (
                            response.server_content
                            and getattr(response.server_content, "interrupted", False)
                        ):
                            was_active_turn = gemini_turn_active
                            intr_turn_id = turn_id
                            intr_client_id = turn_client_id
                            pcm_coalesce_buf.clear()
                            pcm_bytes_in_turn = 0
                            flushed_audio_bytes_in_turn = 0
                            trailing_zero_bytes_in_turn = 0
                            audio_turn_open = False
                            gemini_turn_active = False
                            current_turn_is_text = False
                            turn_client_id = 0
                            pending_text_dispatch_seq = 0
                            audio_end_mono = 0.0
                            pending_response_until_mono = 0.0
                            output_tx_in_turn = False
                            part_text_in_turn = False
                            live_output_text_buf.clear()
                            live_input_tx_buf.clear()
                            if was_active_turn and websocket.client_state != WebSocketState.DISCONNECTED:
                                intr_pkt = {"type": "interrupted", "turn_id": intr_turn_id}
                                if intr_client_id > 0:
                                    intr_pkt["client_turn_id"] = intr_client_id
                                await websocket.send_json(intr_pkt)

                        # Transcription events
                        if response.server_content:
                            sc = response.server_content
                            input_tx = getattr(sc, "input_transcription", None)
                            if input_tx and (getattr(input_tx, "text", None) or getattr(input_tx, "finished", False)):
                                chunk_tx = getattr(input_tx, "text", "") or ""
                                if chunk_tx:
                                    live_input_tx_buf.append(chunk_tx)
                                if getattr(input_tx, "finished", False):
                                    full_voice_tx = "".join(live_input_tx_buf).strip() or chunk_tx.strip()
                                    live_input_tx_buf.clear()
                                    if full_voice_tx:
                                        last_live_user_text = full_voice_tx
                                        latest_user_utterance = full_voice_tx
                                    if user_role == "guest" and full_voice_tx:
                                        _maybe_learn_guest_name(full_voice_tx, awaiting_prompt=True)
                                    voice_req_slides = extract_requested_slides(full_voice_tx)
                                    if voice_req_slides and websocket.client_state != WebSocketState.DISCONNECTED:
                                        if len(voice_req_slides) >= 2:
                                            await websocket.send_json({
                                                "type": "tool_call",
                                                "name": "control_website",
                                                "args": {
                                                    "action": "guided_tour",
                                                    "route": voice_req_slides[0],
                                                    "slides": voice_req_slides,
                                                    "interval_ms": 6500,
                                                },
                                            })
                                        else:
                                            await websocket.send_json({
                                                "type": "tool_call",
                                                "name": "control_website",
                                                "args": {
                                                    "action": "navigate",
                                                    "route": voice_req_slides[0],
                                                },
                                            })
                                if chunk_tx and websocket.client_state != WebSocketState.DISCONNECTED:
                                    await websocket.send_json({
                                        "type": "user_transcript",
                                        "text": chunk_tx,
                                        "finished": getattr(input_tx, "finished", False),
                                    })
                            else:
                                interim_tx = getattr(sc, "interim_input_transcription", None)
                                if interim_tx and getattr(interim_tx, "text", None):
                                    if websocket.client_state != WebSocketState.DISCONNECTED:
                                        await websocket.send_json({
                                            "type": "user_transcript",
                                            "text": interim_tx.text,
                                            "interim": True,
                                        })

                            output_tx = getattr(sc, "output_transcription", None)
                            if output_tx and getattr(output_tx, "text", None) and not part_text_in_turn:
                                pending_user_text = None
                                _mark_dispatch_responded()
                                if not gemini_turn_active:
                                    turn_id = max(turn_id, completed_turn_id) + 1
                                    gemini_turn_active = True
                                    turn_client_id = active_client_turn_id
                                    pending_response_until_mono = 0.0
                                    output_tx_in_turn = False
                                    part_text_in_turn = False
                                    pcm_bytes_in_turn = 0
                                    flushed_audio_bytes_in_turn = 0
                                    trailing_zero_bytes_in_turn = 0
                                    live_output_text_buf.clear()
                                output_tx_in_turn = True
                                live_output_text_buf.append(output_tx.text)
                                if websocket.client_state != WebSocketState.DISCONNECTED:
                                    tx_pkt = {
                                        "type": "transcript",
                                        "text": output_tx.text,
                                        "turn_id": turn_id,
                                    }
                                    if turn_client_id > 0:
                                        tx_pkt["client_turn_id"] = turn_client_id
                                    await websocket.send_json(tx_pkt)

                            # Audio and Model Turn - ONLY single audio stream with turn_id to eliminate overlap
                            if sc.model_turn and sc.model_turn.parts:
                                for part in sc.model_turn.parts:
                                    if part.inline_data and part.inline_data.data:
                                        pending_user_text = None
                                        _mark_dispatch_responded()
                                        if not gemini_turn_active:
                                            turn_id = max(turn_id, completed_turn_id) + 1
                                            gemini_turn_active = True
                                            turn_client_id = active_client_turn_id
                                            pending_response_until_mono = 0.0
                                            output_tx_in_turn = False
                                            pcm_bytes_in_turn = 0
                                            flushed_audio_bytes_in_turn = 0
                                            trailing_zero_bytes_in_turn = 0
                                            live_output_text_buf.clear()
                                        raw_pcm = part.inline_data.data
                                        pcm_dur = len(raw_pcm) / 48000.0
                                        audio_end_mono = max(time.monotonic(), audio_end_mono) + pcm_dur
                                        pcm_coalesce_turn_id = turn_id
                                        pcm_coalesce_client_turn_id = turn_client_id
                                        pcm_bytes_in_turn += len(raw_pcm)
                                        if any(b > 2 for b in raw_pcm[:64]) or max(abs(int.from_bytes(raw_pcm[i:i+2], "little", signed=True)) for i in range(0, len(raw_pcm) - 1, max(2, len(raw_pcm) // 16))) > 64:
                                            trailing_zero_bytes_in_turn = 0
                                        else:
                                            trailing_zero_bytes_in_turn += len(raw_pcm)
                                        pcm_coalesce_buf.extend(raw_pcm)
                                        if len(pcm_coalesce_buf) >= 9600:
                                            await flush_coalesced_pcm()
                                    if part.text and not output_tx_in_turn and not getattr(part, "thought", False):
                                        pending_user_text = None
                                        _mark_dispatch_responded()
                                        if not gemini_turn_active:
                                            turn_id = max(turn_id, completed_turn_id) + 1
                                            gemini_turn_active = True
                                            turn_client_id = active_client_turn_id
                                            pending_response_until_mono = 0.0
                                            pcm_bytes_in_turn = 0
                                            flushed_audio_bytes_in_turn = 0
                                            trailing_zero_bytes_in_turn = 0
                                            live_output_text_buf.clear()
                                        part_text_in_turn = True
                                        live_output_text_buf.append(part.text)
                                        if websocket.client_state != WebSocketState.DISCONNECTED:
                                            tx_pkt = {
                                                "type": "transcript",
                                                "text": part.text,
                                                "turn_id": turn_id,
                                            }
                                            if turn_client_id > 0:
                                                tx_pkt["client_turn_id"] = turn_client_id
                                            await websocket.send_json(tx_pkt)

                            # Emit turn_complete cleanly ONLY on genuine turn_complete or sustained post-speech silence (1.8s).
                            # Do NOT split turn_id early on generation_complete while trailing PCM frames are still streaming!
                            is_turn_done = (
                                getattr(sc, "turn_complete", False)
                                or (gemini_turn_active and pcm_bytes_in_turn >= 12000 and trailing_zero_bytes_in_turn >= 86400)
                            )
                            if is_turn_done and turn_id > completed_turn_id:
                                completed_turn_id = turn_id
                                completed_dispatch_seqs.add(turn_dispatch_seq)
                                if len(completed_dispatch_seqs) > 32:
                                    min_c = turn_dispatch_seq - 24
                                    for old_k in [k for k in completed_dispatch_seqs if k < min_c]:
                                        completed_dispatch_seqs.discard(old_k)
                                pending_user_text = None
                                await flush_coalesced_pcm()
                                combined_live_reply = _re_hi.sub(
                                    r"\b(\w+(?:\s+\w+){0,4})(?:\s+\1\b)+",
                                    r"\1",
                                    "".join(live_output_text_buf).strip(),
                                    flags=_re_hi.IGNORECASE,
                                )
                                combined_live_reply = _re_hi.sub(
                                    r"([^.!?]{6,240}[.!?])\s*\1+",
                                    r"\1",
                                    combined_live_reply,
                                    flags=_re_hi.IGNORECASE,
                                )
                                live_output_text_buf.clear()
                                audio_sent_bytes = flushed_audio_bytes_in_turn
                                if (
                                    audio_sent_bytes < 4800
                                    and combined_live_reply
                                    and websocket.client_state != WebSocketState.DISCONNECTED
                                ):
                                    live_logger.warning(
                                        f"[DAS Live Proxy] Live turn completed with text but insufficient audio (bytes={audio_sent_bytes}); synthesizing Puck PCM immediately."
                                    )
                                    from backend.routers.voice_routes import synthesize_puck_pcm
                                    tts_res = await synthesize_puck_pcm(combined_live_reply)
                                    if (
                                        tts_res
                                        and tts_res.get("pcm_base64")
                                        and websocket.client_state != WebSocketState.DISCONNECTED
                                    ):
                                        await _send_chunked_pcm_b64(
                                            websocket,
                                            tts_res["pcm_base64"],
                                            int(tts_res.get("sample_rate") or 24000),
                                            turn_id,
                                            client_turn_id=turn_client_id,
                                        )
                                        _mark_audio_dispatched()
                                pcm_bytes_in_turn = 0
                                flushed_audio_bytes_in_turn = 0
                                trailing_zero_bytes_in_turn = 0
                                if last_live_user_text and combined_live_reply:
                                    fallback_history.append({"role": "user", "content": last_live_user_text})
                                    fallback_history.append({"role": "assistant", "content": combined_live_reply})
                                    if len(fallback_history) > 12:
                                        del fallback_history[:-12]
                                    last_live_user_text = None
                                tc_client_id = turn_client_id
                                audio_turn_open = False
                                gemini_turn_active = False
                                current_turn_is_text = False
                                turn_client_id = 0
                                if pending_text_dispatch_seq == turn_dispatch_seq:
                                    pending_text_dispatch_seq = 0
                                pending_response_until_mono = 0.0
                                output_tx_in_turn = False
                                part_text_in_turn = False
                                if websocket.client_state != WebSocketState.DISCONNECTED:
                                    tc_pkt = {"type": "turn_complete", "turn_id": turn_id}
                                    if tc_client_id > 0:
                                        tc_pkt["client_turn_id"] = tc_client_id
                                    await websocket.send_json(tc_pkt)

                        # Handle Function Calling inside active session.receive() stream
                        if response.tool_call:
                            nonlocal post_tool_watchdog_task, in_flight_tool_calls
                            pending_user_text = None
                            _mark_dispatch_responded()
                            tool_dispatch_seq = turn_dispatch_seq
                            tool_turn_before = turn_id
                            tool_client_id = active_client_turn_id
                            tool_user_query = last_live_user_text or ""
                            function_responses = []
                            executed_summary = []
                            in_flight_tool_calls += 1
                            tool_calls_idle.clear()
                            try:
                                for fc in response.tool_call.function_calls:
                                    exec_res = await _execute_single_tool_call(
                                        fc.name,
                                        dict(fc.args or {}),
                                        str(fc.id or f"tc_{turn_id}_{int(time.monotonic() * 1000)}"),
                                        active_sess=active_sess,
                                    )
                                    res_dict = exec_res if isinstance(exec_res, dict) else {"result": str(exec_res)}
                                    executed_summary.append(f"{fc.name}: {json.dumps(res_dict, default=str)[:500]}")
                                    function_responses.append(
                                        types.FunctionResponse(
                                            name=fc.name,
                                            id=fc.id,
                                            response=res_dict,
                                        )
                                    )
                            finally:
                                in_flight_tool_calls = max(0, in_flight_tool_calls - 1)
                                if in_flight_tool_calls == 0:
                                    tool_calls_idle.set()
                                    _mark_activity()

                            if function_responses:
                                summary_text = "\n".join(executed_summary)
                                try:
                                    async with send_lock:
                                        await active_sess.send_tool_response(
                                            function_responses=function_responses
                                        )
                                except Exception as tool_send_err:
                                    live_logger.warning(
                                        f"[DAS Live Proxy] send_tool_response failed ({tool_send_err}); delivering spoken summary via REST + Puck."
                                    )
                                    completed_dispatch_seqs.add(tool_dispatch_seq)
                                    await close_live_session(active_sess)
                                    rescue_query = tool_user_query or "Explain clearly what just opened or executed on screen."
                                    await _deliver_fallback_turn(
                                        rescue_query,
                                        client_turn_id=tool_client_id,
                                        pre_executed_summary=summary_text,
                                    )
                                    break
                                if post_tool_watchdog_task and not post_tool_watchdog_task.done():
                                    post_tool_watchdog_task.cancel()

                                # Bind this tool call's values now: the loop reassigns these names on the next
                                # tool call, and a late-binding closure would read the newer call's values.
                                async def _post_tool_watchdog(
                                    tool_turn_before=tool_turn_before,
                                    tool_dispatch_seq=tool_dispatch_seq,
                                    tool_client_id=tool_client_id,
                                    tool_user_query=tool_user_query,
                                    summary_text=summary_text,
                                    watched_sess=active_sess,
                                ):
                                    await asyncio.sleep(3.2)
                                    if (
                                        websocket.client_state == WebSocketState.DISCONNECTED
                                        or turn_id > tool_turn_before
                                        or gemini_turn_active
                                        or tool_dispatch_seq in completed_dispatch_seqs
                                        or (tool_client_id > 0 and active_client_turn_id > tool_client_id)
                                    ):
                                        return
                                    completed_dispatch_seqs.add(tool_dispatch_seq)
                                    live_logger.warning(
                                        f"[DAS Live Proxy] Post-tool silent 3.2s (seq={tool_dispatch_seq}); delivering spoken summary via REST + Puck."
                                    )
                                    await close_live_session(watched_sess)
                                    rescue_query = tool_user_query or "Explain clearly what just opened or executed on screen."
                                    await _deliver_fallback_turn(
                                        rescue_query,
                                        client_turn_id=tool_client_id,
                                        pre_executed_summary=summary_text,
                                    )

                                pt_task = asyncio.create_task(_post_tool_watchdog())
                                post_tool_watchdog_task = pt_task
                                fallback_tasks.add(pt_task)
                                pt_task.add_done_callback(fallback_tasks.discard)

                    if not yielded_any and is_gemini_ws_closed(active_sess):
                        break

            except (WebSocketDisconnect, asyncio.CancelledError):
                return
            except Exception as stream_err:
                err_str = str(stream_err)
                err_lower = err_str.lower()
                if "1011" in err_str or "exhausted" in err_lower or "quota" in err_lower or "429" in err_str:
                    live_quota_cooldown_until = time.monotonic() + 20.0
                live_logger.info(f"[Gemini Stream Notice] Upstream session ended cleanly ({err_str[:160]}); browser stays ONLINE.")
            finally:
                # Release ONLY the upstream Gemini Live session; keep the browser WebSocket ONLINE!
                if session is active_sess:
                    await close_live_session(active_sess)
                if pending_user_text and websocket.client_state != WebSocketState.DISCONNECTED:
                    text_to_rescue = pending_user_text
                    pending_user_text = None
                    _mark_dispatch_responded()
                    t = asyncio.create_task(
                        _deliver_fallback_turn(text_to_rescue, client_turn_id=active_client_turn_id)
                    )
                    fallback_tasks.add(t)
                    t.add_done_callback(fallback_tasks.discard)

        async def idle_reaper_loop():
            idle_limit = 180.0
            while websocket.client_state != WebSocketState.DISCONNECTED:
                if session is None:
                    await activity_event.wait()
                    activity_event.clear()
                    continue

                remaining = max(0.0, idle_limit - (time.monotonic() - last_activity_mono))
                try:
                    await asyncio.wait_for(activity_event.wait(), timeout=remaining)
                except asyncio.TimeoutError:
                    logger.debug("Ignored exception in live_proxy", exc_info=True)
                activity_event.clear()

                if websocket.client_state == WebSocketState.DISCONNECTED:
                    break
                if time.monotonic() - last_activity_mono < idle_limit:
                    continue
                if is_turn_busy() or audio_turn_open:
                    await activity_event.wait()
                    activity_event.clear()
                    continue

                if session is not None:
                    live_logger.info("[DAS Live Proxy] Releasing idle upstream Gemini Live slot (browser stays ONLINE).")
                    await close_live_session(session)

        async def _proactive_prewarm():
            if not session_auth_ready.is_set():
                try:
                    await asyncio.wait_for(session_auth_ready.wait(), timeout=0.15)
                except asyncio.TimeoutError:
                    logger.debug("Ignored exception in live_proxy", exc_info=True)
            if time.monotonic() < live_quota_cooldown_until or _PREWARM_SEM.locked():
                return
            async with _PREWARM_SEM:
                await ensure_live_session()

        b_task = asyncio.create_task(receive_from_browser())
        reaper_task = asyncio.create_task(idle_reaper_loop())
        prewarm_task = asyncio.create_task(_proactive_prewarm())
        fallback_tasks.add(prewarm_task)
        prewarm_task.add_done_callback(fallback_tasks.discard)
        try:
            await b_task
        finally:
            reaper_task.cancel()
            for ft in list(fallback_tasks):
                ft.cancel()
            await close_live_session()

    except (WebSocketDisconnect, asyncio.CancelledError):
        logger.debug("Ignored exception in live_proxy", exc_info=True)
    except Exception as e:
        live_logger.exception(f"[DAS Live Proxy Exception] {type(e).__name__}: {e}")
        try:
            await websocket.send_json({"type": "error", "message": DAS_RECONNECTING_MESSAGE})
            await websocket.close(code=1011, reason="DAS reconnecting")
        except Exception:
            logger.debug("Ignored exception in live_proxy", exc_info=True)
    finally:
        if session_cm:
            try:
                await session_cm.__aexit__(None, None, None)
            except Exception:
                logger.debug("Ignored exception in live_proxy", exc_info=True)