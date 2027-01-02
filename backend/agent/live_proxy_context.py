from backend.identity import title_from_hint


def honorific_label(role: str, guest_name: str) -> str:
    normalized_role = (role or "guest").lower().strip()
    if normalized_role == "boss":
        return "Boss"
    return title_from_hint(normalized_role) or guest_name or "Guest"


def self_identity_reply(role: str, guest_name: str) -> str:
    normalized_role = (role or "guest").lower().strip()
    if normalized_role == "boss":
        return "You're Boss — Bommali Dileep, my creator and the architect of Pathfinder 2.0!"
    if normalized_role in ("madam", "mam", "ma'am"):
        return "You're signed in as Madam — welcome to Pathfinder 2.0! How can I help you today?"
    if normalized_role == "sir":
        return "You're signed in as Sir — welcome to Pathfinder 2.0! How can I help you today?"
    if guest_name:
        return f"You're {guest_name}! I remember your name — how can I help you on Pathfinder 2.0 today?"
    return "You're exploring Pathfinder 2.0 in a Guest session — tell me your name once and I'll remember it!"


def capabilities_reply(role: str, guest_name: str) -> str:
    normalized_role = (role or "guest").lower().strip()
    address = (
        "Boss"
        if normalized_role == "boss"
        else "Madam"
        if normalized_role in ("madam", "mam", "ma'am")
        else "Sir"
        if normalized_role == "sir"
        else (guest_name or "there")
    )
    return (
        f"I'm DAS, your Pathfinder voice assistant, {address}. "
        "I can navigate and explain all 6 slides when you ask, audit your resume and target job descriptions, "
        "open our 11-language online compiler to write, fix, edit, and run code in C, C++, Python, Java, JavaScript, TypeScript, SQL, Go, Rust, C#, and PHP, "
        "update your CGPA or profile live, coach you through mock interviews and project defense, and answer real-world questions honestly — "
        "just tell me whichever slide or task you want me to open."
    )


def exact_hi_reply(role: str, guest_name: str, count: int) -> str:
    normalized_role = (role or "guest").lower().strip()
    if normalized_role == "guest":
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
        if normalized_role == "boss":
            return "Hi Boss! What can I do for you?"
        if normalized_role in ("madam", "mam", "ma'am"):
            return "Hi Madam! What can I do for you?"
        return "Hi Sir! What can I do for you?"
    if normalized_role == "boss":
        return "Hi Boss, I'm here!"
    if normalized_role in ("madam", "mam", "ma'am"):
        return "Hi Madam, I'm here!"
    return "Hi Sir, I'm here!"


def format_page_context_note(page_context: dict) -> str:
    if not page_context:
        return ""
    tab = page_context.get("activeTab") or page_context.get("activeSlide") or "overview"
    title = page_context.get("tabTitle") or page_context.get("slideLabel") or tab
    chance = page_context.get("readinessChance")
    role_target = page_context.get("targetRole") or ""
    card_ctx = page_context.get("activeProject") or page_context.get("projectTitle") or page_context.get("cardContext") or ""
    user_name = page_context.get("userName") or ""
    ctx_email = page_context.get("userEmail") or ""
    hon = page_context.get("honorific") or ""
    focus = page_context.get("focusOnDas")
    parts_ctx = [f"Slide={tab} ({title})"]
    if hon or user_name:
        parts_ctx.append(f"User={user_name or 'Visitor'} ({hon or 'Sir'})")
    if ctx_email:
        parts_ctx.append(f"Email={ctx_email}")
    if card_ctx:
        parts_ctx.append(f"FocusedCard={card_ctx}")
    if chance is not None:
        parts_ctx.append(f"Readiness={chance}%")
    if page_context.get("cgpa") is not None:
        parts_ctx.append(f"CGPA={page_context.get('cgpa')}")
    if page_context.get("branch"):
        parts_ctx.append(f"Branch={page_context.get('branch')}")
    if page_context.get("backlogs") is not None:
        parts_ctx.append(f"Backlogs={page_context.get('backlogs')}")
    if page_context.get("internships") is not None:
        parts_ctx.append(f"Internships={page_context.get('internships')}")
    if page_context.get("coding") is not None:
        parts_ctx.append(f"Coding={page_context.get('coding')}/10")
    if page_context.get("communication") is not None:
        parts_ctx.append(f"Comm={page_context.get('communication')}/10")
    if page_context.get("projectsCount") is not None:
        parts_ctx.append(f"Projects={page_context.get('projectsCount')}")
    if role_target:
        parts_ctx.append(f"TargetRole={role_target}")
    skills_sample = page_context.get("skillsSample")
    if isinstance(skills_sample, list) and skills_sample:
        parts_ctx.append(f"Skills={','.join(str(s) for s in skills_sample[:8])}")
    if page_context.get("bestAts") is not None:
        parts_ctx.append(f"BestATS={page_context.get('bestAts')}/100")
    if page_context.get("arenaAvg") is not None:
        parts_ctx.append(
            f"CodingArenaAvg={page_context.get('arenaAvg')}% ({page_context.get('arenaCount', 0)} runs)"
        )
    if page_context.get("interviewAvg") is not None:
        parts_ctx.append(
            f"InterviewAvg={page_context.get('interviewAvg')}% ({page_context.get('interviewCount', 0)} rounds)"
        )
    if page_context.get("roadmapWeeksDone"):
        parts_ctx.append(f"RoadmapWeeksDone={page_context.get('roadmapWeeksDone')}/6")
    if page_context.get("githubVerifiedScore") is not None:
        parts_ctx.append(f"GitHubAudit={page_context.get('githubVerifiedScore')}/100")
    if page_context.get("compilerOpen"):
        comp_lang = page_context.get("compilerLanguage") or "python"
        comp_lines = page_context.get("compilerLines", 0)
        comp_err = page_context.get("compilerError") or ""
        parts_ctx.append(
            f"Compiler=OPEN({comp_lang}, {comp_lines} lines"
            + (f", err={comp_err[:60]}" if comp_err else "")
            + ")"
        )
    if page_context.get("sessionMinutes") is not None:
        parts_ctx.append(f"SessionMin={page_context.get('sessionMinutes')}m")
    visited = page_context.get("visitedSlides")
    if isinstance(visited, list) and visited:
        parts_ctx.append(f"VisitedTrail={'->'.join(str(v) for v in visited[-6:])}")
    recent_acts = page_context.get("recentActions")
    if isinstance(recent_acts, list) and recent_acts:
        parts_ctx.append(f"RecentActivity={'; '.join(str(a) for a in recent_acts[-4:])}")
    if page_context.get("lastClicked"):
        parts_ctx.append(f"LastClick={page_context.get('lastClicked')}")
    if focus:
        parts_ctx.append("FocusOnDAS=ON")
    return "[Live Screen Context: " + ", ".join(parts_ctx) + "]"


def normalize_quiet_pcm16(pcm_bytes: bytes, logger) -> bytes:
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
        peak = max((abs(sample) for sample in samples), default=0)
        if 0 < peak < 6000:
            gain = min(6.0, 18000.0 / peak)
            if gain > 1.15:
                for idx, sample in enumerate(samples):
                    scaled = int(sample * gain)
                    samples[idx] = 32767 if scaled > 32767 else (-32768 if scaled < -32768 else scaled)
                if sys.byteorder == "big":
                    samples.byteswap()
                return samples.tobytes()
    except Exception:
        logger.debug("Ignored exception in live_proxy", exc_info=True)
    return pcm_bytes
