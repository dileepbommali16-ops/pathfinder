"""Tool declarations for the DAS live voice session."""

from google.genai import types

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
