"""Offline replies used when no AI provider answers."""

import re
import difflib
from typing import Optional, Dict, Any, List
from backend.models import StudentProfile
from backend.site_knowledge import find_project_blueprint, generate_project_guide, answer_builder_or_monitor_question
from backend.data_service import get_projects


from backend.identity import _extract_remembered_guest_name, _resolve_verified_honorific
from backend.text_match import _GREETING_QUERY_PREFIX, _matches_exact_query

def _calculate_similarity(text1: str, text2: str) -> float:
    if not text1 or not text2:
        return 0.0
    return difflib.SequenceMatcher(None, text1.strip().lower(), text2.strip().lower()).ratio()


def generate_smart_fallback_reply(
    message: str,
    history: Optional[List[Any]] = None,
    profile: Optional[StudentProfile] = None,
    active_tab: Optional[str] = None,
    page_context: Optional[Dict[str, Any]] = None
) -> str:
    """
    High-fidelity domain intelligence fallback.
    When live LLMs are unreachable or rate-limited, this engine synthesizes
    authoritative, context-grounded responses using Pathfinder's complete 6-slide platform
    knowledge, project mentorship library, builder encyclopedia, and cohort data.
    """
    clean_msg = (message or "").strip()
    low_msg = clean_msg.lower()
    verified_honorific = _resolve_verified_honorific(profile, page_context)
    honorific_fallback = verified_honorific

    # 0. Screen/Identity Monitoring & Modern AI Builder Ecosystem Q&A (before single blueprint hijack)
    builder_or_monitor_reply = answer_builder_or_monitor_question(
        clean_msg,
        profile=profile,
        active_tab=active_tab,
        page_context=page_context,
        honorific=verified_honorific,
    )
    if builder_or_monitor_reply:
        return builder_or_monitor_reply

    # 1. Project Blueprint queries (covers "Let's discuss how to build...", project names, IDs)
    matched_proj = find_project_blueprint(clean_msg, history=history, page_context=page_context)
    if matched_proj:
        return generate_project_guide(matched_proj, query=clean_msg, history=history)

    # 2. Always reply in English to match locked male Puck neural voice
    # Normalize typos (e.g. roadap -> roadmap)
    norm_msg = re.sub(r"\b(roadap|rodmap|roamap|rdmap)\b", "roadmap", low_msg)

    # Social Banter, Humor & Emotional Intelligence
    if any(k in norm_msg for k in ("i love you", "love you bro", "love you", "i love u", "love u")):
        return (
            "❤️ **Haha, Love You Too Bro!**\n\n"
            "I really appreciate the good vibes! But as your personal placement mentor, my ultimate mission is to make sure **top product companies and hiring managers fall head-over-heels in love with your resume and problem-solving skills!** 😉🚀\n\n"
            "Let's channel that positive energy into solid career milestones:\n"
            "- 🗺️ **6-Week DSA Sprint**: Master the 75 patterns tested by Tier-1 companies.\n"
            "- 🚀 **Flagship Project**: Build a distributed system architecture that amazes interviewers.\n"
            "- 📄 **ATS Resume Studio**: Format bullet points with quantifiable impact metrics.\n\n"
            "*What are we tackling today? Let me know!*"
        )

    if any(k in norm_msg for k in ("tell me a joke", "joke", "funny", "make me laugh")):
        return (
            "😂 **Developer Humor**\n\n"
            "> **Why do programmers always prefer dark mode?**\n"
            "> *Because light attracts bugs!* 🐛💻\n\n"
            "---\n\n"
            "> **There are only 10 types of people in the world:**\n"
            "> *Those who understand binary, and those who secure Tier-1 campus placement offers!* 🎯✨\n\n"
            "---\n\n"
            "Feeling refreshed? Let's take that energy and conquer another coding milestone!"
        )

    # Purpose / Use of the Roadmap (Deep, Inspiring Explanation)
    if any(k in norm_msg for k in ("use of roadmap", "why roadmap", "what is roadmap", "explain roadmap", "benefit of roadmap", "roadmap use", "how does roadmap help", "use of roadap")):
        return (
            "🗺️ **Why Follow the 6-Week Placement Roadmap?**\n\n"
            "The biggest mistake engineering students make is **randomly grinding 300+ LeetCode problems without direction**, only to freeze when a recruiter asks an unseen variation in a live interview!\n\n"
            "Here is the exact strategic advantage our **6-Week Sprint Roadmap** gives you:\n\n"
            "1. 🎯 **Master Patterns, Not Individual Questions**:\n"
            "   - You don't need to solve 1,000 problems! Mastering **7 fundamental patterns** (*Sliding Window, Fast & Slow Pointers, Monotonic Stack, BFS/DFS, Binary Search, and 1D/2D Dynamic Programming*) covers many commonly asked technical interview question types.\n"
            "2. ⏱️ **Paced, Systematic Milestones**:\n"
            "   - **Weeks 1–2**: Core Arrays, Hashing, Two Pointers, and Linked Lists.\n"
            "   - **Weeks 3–4**: Hierarchical data — Trees, BSTs, and Graph Traversals.\n"
            "   - **Week 5**: Scalability — Caching, Concurrency, and System Design basics.\n"
            "   - **Week 6**: STAR Behavioral stories, Resume polishing, and Mock Viva grilling.\n"
            "3. 🛡️ **Guarantees Zero Technical Blindspots**:\n"
            "   - Prevents the fatal trap of being great at Arrays while completely failing Graph algorithms or Token-Bucket Rate Limiters.\n\n"
            "*Aim for about 2 focused hours a day and track your progress weekly.*"
        )

    # 3. Quick Action: Explain Pathfinder simply
    if any(k in low_msg for k in ("explain pathfinder simply", "what is pathfinder", "how does pathfinder work", "explain simply")):
        return (
            "🎯 **Pathfinder in Simple Terms**\n\n"
            "Think of Pathfinder as your personal **'Placement Flight Controller & GPS'** for engineering placement preparation! 🚀\n\n"
            "Here is how it powers your placement preparation:\n"
            "- **Placement Prediction**: Input your CGPA, coding confidence, backlogs, and internships to compute a hybrid score: a cross-validated Random Forest score on the 972-record synthetic placement dataset blended with an evidence rubric (projects, skills, GitHub, LeetCode, certifications, ATS).\n"
            "- **Skill Gap Identification**: Detects exact gaps between your current skill set and hiring benchmarks for top MNCs and product companies.\n"
            "- **JD & Resume Lab + Coding & Viva Arena (Slides 02–03)**: Aligns your resume to any target company JD with Google X-Y-Z bullets, plus an 11-language live code compiler, Complexity Viva oral defense, and hiring committee verdicts.\n"
            "- **What-If & GitHub Proof (Slide 04)**: Interactive Random Forest counterfactual sliders, Fastest Path to 75%+ ROI optimizer, and Live GitHub Proof-of-Work audit.\n"
                "- **Dataset & Roadmap + My Progress (Slides 05–06)**: 972-record synthetic placement analytics, an interactive 6-week placement sprint, and live readiness trend tracking.\n\n"
                "What role are you targeting (e.g. SDE, Frontend, Data Engineer, AI/ML)? Let me know and we will get you interview-ready!"
            )

    # 4. Quick Action: Explain to a non-technical person
    if any(k in low_msg for k in ("non-technical", "non technical", "analogy", "explain to parents", "layman")):
        return (
            "💡 **Explaining Pathfinder to a Non-Technical Person / Parents**\n\n"
            "Imagine preparing to run a competitive marathon, but you don't know if your current running speed is enough to win a medal. "
            "Instead of guessing, you hire an experienced Olympic coach who has coached 1,000 previous runners.\n\n"
            "That coach:\n"
            "1. Analyzes your current fitness level (academics, coding skills, and practical experience).\n"
            "2. Tells you exactly what exercises you need (which specific software technologies to practice).\n"
            "3. Gives you a week-by-week training calendar so you are in peak shape by race day!\n\n"
            "**Pathfinder is that digital coach for engineering students**, turning confusing placement anxiety into a clear, confident step-by-step path to an engineering job! 🎓✨"
        )

    # 5. Quick Action: Project ideas for my branch
    if any(k in low_msg for k in ("project ideas for my branch", "project ideas", "recommend projects", "projects for")):
        user_branch = "CSE"
        if profile and hasattr(profile, "branch") and profile.branch:
            user_branch = profile.branch
        elif isinstance(profile, dict) and profile.get("branch"):
            user_branch = profile["branch"]

        projs = get_projects()
        curated = [p for p in projs if user_branch.lower() in str(p.get("domain", "")).lower() or user_branch.lower() in str(p.get("techStack", "")).lower()]
        if not curated:
            curated = projs[:4]
        else:
            curated = curated[:4]

        lines = [f"🚀 **Top Recommended Production Project Blueprints for `{user_branch}` Candidates:**\n"]
        for p in curated:
            stack_str = ", ".join(p.get("techStack", [])[:4])
            lines.append(
                f"### • [{p.get('id')}] {p.get('title')}\n"
                f"- **Difficulty & Track**: `{p.get('difficulty')}` | {p.get('domain')}\n"
                f"- **Core Tech Stack**: `{stack_str}`\n"
                f"- **Overview**: {p.get('overview')}\n"
                f"- **Resume Impact**: {p.get('resumeBullet')}\n"
            )
        lines.append(
            "\n💡 *Want to build any of these? Tap 'Discuss Architecture with AI Coach' on that project card or ask me: 'How do I build project [id]?' and I will generate the complete system architecture, step-by-step build order, and viva defense talking points!*"
        )
        return "\n".join(lines)

    # 6. Quick Action: Start Mock Interview
    if any(k in low_msg for k in ("start mock interview", "mock interview", "interview me")):
        target_role = "Software Development Engineer (SDE)"
        if profile and hasattr(profile, "target_role") and profile.target_role:
            target_role = profile.target_role
        elif isinstance(profile, dict) and profile.get("target_role"):
            target_role = profile["target_role"]

        return (
            f"🎙️ **Pathfinder AI Mock Interview: {target_role}**\n\n"
            f"Welcome! Let's simulate a real Technical Screening Round for **{target_role}**.\n\n"
            "### 📌 Scenario Question:\n"
            "> *\"You are designing an API endpoint that receives high-volume write requests during peak campus drive registrations. "
            "Suddenly, the downstream database begins throwing timeout errors and response times spike to 5 seconds. "
            "Walk me through how you would architect an asynchronous buffer, manage backpressure, and prevent data loss.\"*\n\n"
            "**Take your time! Type your answer below**, covering:\n"
            "1. Architecture pattern (e.g. Message Queue, Redis Streams, or Celery)\n"
            "2. How you would acknowledge the client immediately\n"
            "3. How workers consume and handle failures (Dead Letter Queues)\n\n"
            "*Whenever you are ready, reply with your approach and I will evaluate your technical depth!* 🚀"
        )

    # 7. Quick Action: Build 6-Week Roadmap
    if any(k in low_msg for k in ("build 6-week roadmap", "6-week roadmap", "placement roadmap", "study roadmap")):
        target_role = "Software Development Engineer (SDE)"
        if profile and hasattr(profile, "target_role") and profile.target_role:
            target_role = profile.target_role
        elif isinstance(profile, dict) and profile.get("target_role"):
            target_role = profile["target_role"]

        return (
            f"🗺️ **6-Week Accelerated Placement Masterplan: {target_role}**\n\n"
            "Here is your structured sprint curriculum to clear campus recruitment drives:\n\n"
            "### 🗓️ Week 1: Core DSA Foundations & Complexity Analysis\n"
            "- Master Arrays, Two-Pointers, Sliding Window, and HashMaps.\n"
            "- Solve 15 high-frequency LeetCode Mediums; analyze Big-O time and auxiliary space.\n\n"
            "### 🗓️ Week 2: Non-Linear Data Structures & Recursion\n"
            "- Binary Trees, BSTs, DFS/BFS traversals, and Heap / Priority Queues.\n"
            "- Practice classic tree inversion, lowest common ancestor, and top-K frequent elements.\n\n"
            "### 🗓️ Week 3: Core Computer Science Fundamentals\n"
            "- **DBMS**: Normalization (1NF-BCNF), ACID properties, B-Tree vs LSM indexing, and SQL joins.\n"
            "- **Operating Systems**: Process vs Thread, CPU scheduling, Virtual Memory paging, Deadlocks.\n"
            "- **Networks**: TCP 3-way handshake, HTTP/1.1 vs HTTP/2 vs HTTP/3, DNS resolution flow.\n\n"
            "Week 4: Flagship Production Capstone Project\n"
            "- Build or finalize a standout production project and verify its GitHub repository on Slide 04 What-If & GitHub Proof.\n"
            "- Include Docker Compose, OpenAPI documentation, structured logging, and unit tests.\n\n"
            "### 🗓️ Week 5: System Design & Low-Latency API Patterns\n"
            "- In-memory caching (Redis), rate limiting (token bucket algorithm), and database connection pooling.\n"
            "- Practice drawing architecture diagrams and explaining trade-offs.\n\n"
            "### 🗓️ Week 6: Mock Interviews & ATS Resume Tailoring\n"
            "- Conduct 3 timed mock interview rounds with Pathfinder AI Coach.\n"
            "- Quantify every bullet on your resume using Google's X-Y-Z formula: *'Accomplished [X] as measured by [Y], by doing [Z]'*.\n\n"
            "Ready to begin Week 1? Ask me for the top 5 must-solve problems!"
        )

    # 8. Highest package & Synthetic Dataset Statistics
    if any(k in low_msg for k in ("highest package", "highest salary", "max package", "highest lpa")):
        return (
            "📊 **Pathfinder Placement Statistics (972-Record Synthetic Placement Dataset, Generated to Demonstrate the Pipeline):**\n\n"
            "- **Highest Package Overall**: **44.9 LPA** (CSM - Computer Science & Machine Learning), followed by **44.6 LPA** (AIML) and **44.0 LPA** (CSE).\n"
            "- **2026 Dataset Slice (324 records)**: **50.9%** placement rate, **18.0 LPA** average placed CTC, **7.78** average CGPA.\n"
            "- **All 972 Synthetic Records (2024–2026)**: **42.5%** overall placement rate across all 9 engineering branches.\n\n"
            "In this synthetic dataset, higher packages correlate strongly with strong coding scores, internships, and zero active backlogs."
        )

    # 8b. Active Page / Tab / Section ("Ask Coach about this") explanation
    section_match = re.search(r"explain\s+the\s+['\"]([^'\"]+)['\"]\s+section", clean_msg, flags=re.IGNORECASE)
    if section_match or any(
        k in low_msg
        for k in (
            "explain this page",
            "explain this section",
            "explain page",
            "what is this page",
            "what does this page do",
            "what is this showing",
            "what should i do here",
            "tell me about this page",
            "page overview",
        )
    ):
        sec_title = section_match.group(1).strip() if section_match else (active_tab or "Dashboard")
        return (
            f"{honorific_fallback}, the {sec_title} module benchmarks your live profile against reference Tier-1 hiring cutoffs and our 972-record synthetic placement dataset so you can see exactly what helps or hurts your shortlist odds. "
            f"Check your lowest metric or missing keyword inside {sec_title}, test an improvement or practice the matching drill, and save or apply it to watch your readiness update immediately!"
        )

    # 8c. Specific Placement & Backlog Guidance
    if any(k in low_msg for k in ("backlog", "google", "tier 1", "faang", "how to prepare for google")):
        return (
            "🎯 **Cracking Tier-1 / Google with an Academic Backlog: Action Plan**\n\n"
            "Having a backlog or academic dip is common, but here is how top students still crack Tier-1 product offers:\n\n"
            "1. **Clear Backlogs Early**: Prioritize clearing active backlogs during remedial/summer exams so you meet the 0 active backlog cutoff for standard drives.\n"
            "2. **Master the Blind 75 / NeetCode DSA Patterns**: Tier-1 screening rounds test fundamental algorithmic problem-solving (Sliding Window, Two Pointers, Trees, Graphs, DP).\n"
            "3. **Build a Standout Production Capstone**: A deployed distributed system project on your resume with Docker, CI/CD, and Redis caching outweighs GPA concerns for tech evaluations.\n"
            "4. **Target Off-Campus & Referrals**: Product companies like Google, Amazon, and startups hire heavily via open challenges and employee referrals where project depth and DSA mastery matter most!\n\n"
            "Want to start Week 1 of the DSA Sprint or pick an industry project for your branch?"
        )

    # 8. Voice / Audio Issue Feedback Handling (ONLY on genuine audio/hearing complaints, never normal "speak/talk" questions)
    if any(
        k in low_msg
        for k in (
            "vinapadatledhu",
            "vinapadtle",
            "vinipinchatledhu",
            "can't hear",
            "cant hear",
            "no sound",
            "no audio",
            "voice not working",
            "audio issue",
            "mic not working",
        )
    ):
        return (
            f"I hear you clearly, {honorific_fallback}. My Puck voice stream and live 3D lip-sync are active right now — "
            f"if you still cannot hear audio, check your tab mute, system volume, or headset output device, then say anything to test."
        )

    # 9. General Adaptive Mentorship / Honest General-Knowledge Fallback
    p_name = "Candidate"
    p_branch = "Engineering"
    if profile:
        raw_p = profile.model_dump() if hasattr(profile, "model_dump") else (profile if isinstance(profile, dict) else getattr(profile, "__dict__", {}))
        p_dict = raw_p if isinstance(raw_p, dict) else {}
        p_name = p_dict.get("full_name") or p_dict.get("username") or p_dict.get("name") or "Candidate"
        p_branch = p_dict.get("branch") or "Engineering"

    if _matches_exact_query(
        low_msg,
        _GREETING_QUERY_PREFIX
        + r"(?:what(?:'s| is) (?:your|ur) name|who are (?:you|u)|tell me (?:your|ur) name|nee peru enti|your name)",
    ):
        return "I'm DAS, your assistant."

    if _matches_exact_query(
        low_msg,
        _GREETING_QUERY_PREFIX
        + r"(?:(?:what|wt|wht) (?:all )?(?:(?:can|do|will) (?:you|u)|(?:you|u) (?:can|will)?) do(?: (?:for me|here|on this website|in this website))?|what are (?:your|ur) capabilit\w*|how can (?:you|u) help(?: me)?|nuvvu em chey\w*|em cheyyagalav\w*)",
    ):
        addr = (
            _extract_remembered_guest_name(clean_msg, history, profile, page_context) or "there"
            if honorific_fallback == "Guest"
            else honorific_fallback
        )
        return (
            f"I'm DAS, your Pathfinder voice assistant, {addr}. "
            "I can navigate and explain all 6 slides when you ask, audit your resume and target job descriptions, "
            "open our 11-language online compiler to write, fix, edit, and run code in C, C++, Python, Java, JavaScript, TypeScript, SQL, Go, Rust, C#, and PHP, "
            "update your CGPA or profile live, coach you through mock interviews and project defense, and answer real-world questions honestly — "
            "just tell me whichever slide or task you want me to open."
        )

    # Numbered Pathfinder slide requests must remain answerable without a live LLM.
    # The browser performs navigation; this fallback supplies the grounded narration.
    slide_number_names = {
        "one": "1", "first": "1", "1st": "1", "01": "1", "1": "1",
        "two": "2", "second": "2", "2nd": "2", "02": "2", "2": "2",
        "three": "3", "third": "3", "3rd": "3", "03": "3", "3": "3",
        "four": "4", "fourth": "4", "4th": "4", "04": "4", "4": "4",
        "five": "5", "fifth": "5", "5th": "5", "05": "5", "5": "5",
        "six": "6", "sixth": "6", "6th": "6", "06": "6", "6": "6",
    }
    slide_details = {
        "1": (
            "Slide 01 — Overview: See your hybrid placement-readiness score, five-axis skill gaps, and target-company radar.",
            "Use it to identify the weakest metric and compare your profile with hiring targets.",
        ),
        "2": (
            "Slide 02 — JD & Resume Lab: Scan a resume for ATS issues, compare it with a job description, and find missing keywords.",
            "Use the X-Y-Z bullet tailor and one-page PDF export to make your application more relevant to the role.",
        ),
        "3": (
            "Slide 03 — Coding & Viva Arena: Practice in the 11-language compiler, solve coding problems, and defend complexity decisions in a viva.",
            "It also provides company-style mock interviews and STAR project-defense practice.",
        ),
        "4": (
            "Slide 04 — What-If & GitHub Proof: Adjust profile inputs in the ML simulator to see how CGPA, DSA, internships, projects, and backlogs affect the estimate.",
            "The GitHub audit checks public repository and commit evidence against claimed skills, with a proof-report export.",
        ),
        "5": (
            "Slide 05 — Dataset & Roadmap: Explore the 972-record synthetic placement benchmarks and compare outcomes by year, branch, and skill domain.",
            "Follow the six-week roadmap to turn those insights into measurable weekly preparation tasks.",
        ),
        "6": (
            "Slide 06 — My Progress: Track your readiness trend and recorded activity across the placement-preparation workspace.",
            "The page brings together earned ATS, coding, interview, and roadmap progress so you can see what has actually improved.",
        ),
    }
    slide_match = re.search(
        r"\bslides?\s*(?:number\s*)?(?:#\s*)?(one|first|1st|01|1|two|second|2nd|02|2|three|third|3rd|03|3|four|fourth|4th|04|4|five|fifth|5th|05|5|six|sixth|6th|06|6)\b",
        low_msg,
    )
    if slide_match:
        slide_tail = low_msg[slide_match.end():]
        another_slide = re.match(
            r"\s*(?:,|and|&|to|through)\s*(?:slide\s*)?(?:one|first|1st|01|1|two|second|2nd|02|2|three|third|3rd|03|3|four|fourth|4th|04|4|five|fifth|5th|05|5|six|sixth|6th|06|6)\b",
            slide_tail,
        )
        slide_number = slide_number_names.get(slide_match.group(1))
        if slide_number in slide_details and not another_slide:
            return "\n".join(slide_details[slide_number])

    is_career_or_site_query = any(
        k in low_msg
        for k in (
            "pathfinder", "cgpa", "backlog", "branch", "placement", "resume", "ats", "interview",
            "roadmap", "blueprint", "project", "code", "dsa", "leetcode", "github", "skill",
            "salary", "package", "company", "role", "rag", "llm", "vercel", "render", "antigravity",
            "section", "simulator", "what-if", "trajectory", "workspace", "sync", "jd", "tailor",
            "arena", "viva", "cohort", "fraud", "radar", "overview", "dashboard", "settings", "profile",
            "compiler", "c++", "python", "java", "sql", "slide", "slides", "presentation",
        )
    )
    if not is_career_or_site_query and (
        re.search(r"\b(who is|who was|tell me about|what is|explain|history of|about |national|capital|president|prime minister|planet|bird|animal|country|agree)\b", low_msg)
        or (clean_msg.endswith("?") and len(clean_msg.split()) >= 3)
    ):
        return (
            f"My live external search/LLM connection is temporarily unavailable, {honorific_fallback}, so I won't guess, agree, or invent an answer about "
            f"\"{clean_msg[:80]}\" in offline mode — please retry in a moment so I can give you a verified factual answer!"
        )

    remembered_guest_name = (
        _extract_remembered_guest_name(clean_msg, history, profile, page_context)
        if honorific_fallback == "Guest"
        else ""
    )

    is_greeting_only = bool(
        re.match(
            r"^\s*(?:(?:hi+|hello+|hey+|namaste|good\s*(?:morning|afternoon|evening)|yo+|hola|sup|hai+|hlo+|namaskaram)(?:\s+(?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?|das(?:\s+ai)?)[\s!.,?]*$",
            low_msg,
        )
    )
    if is_greeting_only:
        prior_greeted = bool(history and len(history) > 0)
        if honorific_fallback == "Guest":
            if remembered_guest_name:
                return (
                    f"Hi {remembered_guest_name}, I'm right here!"
                    if prior_greeted
                    else f"Hi {remembered_guest_name}! What can I do for you?"
                )
            return (
                "Hi there! What can I do for you? Tell me your name once and I'll remember it!"
                if prior_greeted
                else "Hi! What can I do for you? May I know your name?"
            )
        if prior_greeted:
            return f"Hi {honorific_fallback}, I'm here!"
        return f"Hi {honorific_fallback}! What can I do for you?"

    if _matches_exact_query(
        low_msg,
        _GREETING_QUERY_PREFIX
        + r"(?:who (?:am i|i am|i ?m)|what(?:'s| is) my name|do you know (?:who i (?:am|m)|me)|nenu evaru)",
    ):
        if honorific_fallback == "Boss":
            return "You're Boss — Bommali Dileep, my creator and the architect of Pathfinder 2.0!"
        if honorific_fallback == "Guest":
            if remembered_guest_name:
                return f"You're {remembered_guest_name}! I remember your name — how can I help you on Pathfinder 2.0 today?"
            return "You're exploring Pathfinder 2.0 in a Guest session — tell me your name once and I'll remember it!"
        if p_name and p_name.lower() != "student":
            return f"You're {p_name}, signed in as {honorific_fallback} on Pathfinder 2.0!"
        return f"You're signed in as {honorific_fallback} on Pathfinder 2.0! How can I help you today?"

    return (
        f"I'm here, {honorific_fallback}. "
        f"I'm monitoring your active {active_tab or 'Overview'} view for {p_branch} across all 6 Pathfinder 2.0 slides. "
        f"Ask me to present the website, open the 11-language compiler, review your ATS resume or JD match, run a mock interview, or check your readiness score."
    )
