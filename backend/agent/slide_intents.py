"""Slide data and intent helpers for DAS walkthroughs."""

import re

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

    # Collect every match first, then apply them in the order the user said them.
    found: list[tuple[int, int, list[int]]] = []

    for m in re.finditer(
        r"\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6])\s*(?:to|-|–|through)\s*(?:slide\s*)?([1-6])\b",
        norm_nums,
    ):
        start, end = int(m.group(1)), int(m.group(2))
        step = 1 if start <= end else -1
        found.append((m.start(), 0, list(range(start, end + step, step))))

    for m in re.finditer(
        r"\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6]\b(?:\s*(?:,|and|&|\+|slide|slides)\s*(?:number\s*)?(?:#\s*)?[1-6]\b)*)",
        norm_nums,
    ):
        found.append((m.start(), 1, [int(d) for d in re.findall(r"[1-6]", m.group(1))]))

    for m in re.finditer(r"\b([1-6](?:\s*(?:,|and|&|\+)\s*[1-6])*)\s+slides?\b", norm_nums):
        found.append((m.start(), 1, [int(d) for d in re.findall(r"[1-6]", m.group(1))]))

    for _, _, numbers in sorted(found, key=lambda item: item[:2]):
        for n in numbers:
            _add_num(n)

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
