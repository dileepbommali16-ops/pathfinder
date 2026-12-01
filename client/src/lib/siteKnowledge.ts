/**
 * Pathfinder 2.0 - Client-Side Site Knowledge Registry
 * Provides tab metadata, widget guides, and helper functions to package
 * live on-screen context when the user clicks 'Ask Coach about this'.
 */

export interface TabKnowledge {
  id: string;
  title: string;
  purpose: string;
  widgets: string[];
  dataSource: string;
  howToUse: string;
  limitations: string;
}

export const SITE_KNOWLEDGE: Record<string, TabKnowledge> = {
  overview: {
    id: "overview",
    title: "Dashboard / Platform Overview",
    purpose: "Central command center displaying high-level placement readiness probability, vector gauges, and immediate diagnostic feedback.",
    widgets: [
      "Hero Metrics: Live Placement Readiness Probability Gauge (0-100%), Readiness Tier Badge, and Quick Stats.",
      "Vector Breakdown: Academic index (CGPA), Coding/DSA proficiency, Communication confidence, Practical internship experience, and Backlog eligibility penalty.",
      "Next Immediate Actions Widget: High-impact milestones to boost probability within 7-14 days.",
      "What-If Scenario Simulator: Interactive sandbox to preview how raising CGPA, coding, or adding an internship affects probability."
    ],
    dataSource: "Hybrid score: Random Forest (88% cross-validation accuracy on a 972-record synthetic placement dataset, generated to demonstrate the pipeline; 5 features: cgpa, backlogs, internships, communication_score, coding_score) blended with an evidence rubric (projects, skills, GitHub, LeetCode, certifications, ATS). Input values come from the user's active Student Profile.",
    howToUse: "Review your overall readiness gauge. Click 'What-If Simulator' or 'Readiness Command' to see which exact skill lever provides the highest score delta.",
    limitations: "The percentage score is a statistical probability estimation based on historical placement distributions, not a contractual employment guarantee."
  },
  interview: {
    id: "interview",
    title: "3. Live Coding & Viva Arena (Mock Interview & Project Defense)",
    purpose: "Split-screen 11-language live coding compiler, voice complexity defense, Hiring Committee verdict engine, and Company Mock Interview / STAR Project Defense simulator.",
    widgets: [
      "Split-Screen Live Coding & Voice Viva Arena: Have 3D DAS read problems aloud, run real code in 11 languages, defend time/space complexity via voice or text, and earn STRONG HIRE / HIRE verdicts.",
      "Track Switcher: Switch seamlessly between Company Hiring Rounds (Razorpay, Google, TCS, Amazon) and Project Defense & Viva (Architecture, Database & Scale, Security, Failure Modes).",
      "Audio & Timer Controls: Listen to questions aloud via Puck TTS, speak answers via microphone, and track response speed.",
      "Multi-Vector AI Scorecard: Overall %, Technical Depth, Communication & Clarity, Problem Solving, Keyword Coverage, and Critical Feedback."
    ],
    dataSource: "Real-world engineering coding problems, architecture defense prompts, and 11-language compiler execution graded live by Gemini AI.",
    howToUse: "Click 'Run Code', explain complexity aloud or in text, and click 'Submit Code + Viva for Verdict', or practice Company Rounds & Project Defense below.",
    limitations: "Focuses on high-frequency coding, hiring & architecture defense rounds; combine with deep project walkthroughs."
  },
  action: {
    id: "action",
    title: "Readiness Command / AI Action Centre",
    purpose: "Prescriptive tactical hub that translates assessment gaps into concrete, prioritized daily tasks and milestone checklists.",
    widgets: [
      "Readiness Diagnostic Matrix: Visual gap analysis across Academics, DSA, Projects, and Communication.",
      "Action Card Deck: Prioritized interventions categorized by High/Medium Impact (e.g., Blind 75 LeetCode sprints, STAR interview stories, Resume keyword alignment).",
      "What-If Simulator: Fine-grained slider experiment to calculate expected ROI on time investments."
    ],
    dataSource: "Generated dynamically by evaluating the candidate's profile against reference benchmark cutoffs for top-tier hiring companies.",
    howToUse: "Focus on the top 2 'High Impact' actions first. Complete the recommended tasks to systematically eliminate eligibility barriers.",
    limitations: "Recommendations prioritize general placement criteria and should be tailored if targeting niche research or specialized domains."
  },
  skills: {
    id: "skills",
    title: "6-Week Roadmap & Skill Intelligence",
    purpose: "A sprint-based, structured curriculum guiding the student through DSA, System Design, Core CS, Mock Coding, and Resume Optimization.",
    widgets: [
      "6-Week Timeline: Week-by-week interactive checklist with actionable deliverables.",
      "Skill Gap Radar / Vector Matrix: Visualizes student ratings against required industry standards.",
      "Skill Intelligence Explorer: Deep-dive into technical topics (Arrays, Trees, Dynamic Programming, OS, DBMS, Networks) with recommended resources."
    ],
    dataSource: "Curated technical hiring rubrics from top tech recruiters combined with AI-generated personalized sprint adjustments.",
    howToUse: "Follow one week at a time. Mark actions as completed as you finish coding problems, project modules, or core CS revisions.",
    limitations: "Pacing can be accelerated or extended based on the student's graduation semester and current backlog status."
  },
  coach: {
    id: "coach",
    title: "AI Career Coach Console",
    purpose: "Interactive real-time mentor powered by Google Gemini, capable of conducting mock interviews, explaining code architecture, dissecting platform charts, and chatting warmly in English, Telugu, or Roman Telugu.",
    widgets: [
      "Chat Thread: Multi-turn conversational interface with markdown formatting, code blocks, and syntax highlighting.",
      "Quick Action Chips: Pre-populated prompts ('Start Mock Interview', 'Find My Skill Gaps', 'Review My Resume', 'Suggest Flagship Project', 'Placement Preparation Plan').",
      "Controls: Stop Generation, Regenerate, Clear Chat, and Server Wake-up notification indicator."
    ],
    dataSource: "Direct live inference from Google Gemini models with full site knowledge injection, candidate profile grounding, and statistics from the 972-record synthetic placement dataset, generated to demonstrate the pipeline.",
    howToUse: "Ask anything! Whether you want technical system design explanations, mock behavioral questions, emotional encouragement, or explanations of specific charts on the website.",
    limitations: "The AI mentor provides guidance and educational mentorship; it does not grade university coursework or guarantee job placement."
  },
  projects: {
    id: "projects",
    title: "4. What-If ML Simulator & GitHub Proof-of-Work",
    purpose: "Interactive Random Forest counterfactual simulator and live GitHub Proof-of-Work verifier that ranks the fastest actions to cross Tier-1 placement cutoffs and audits real repositories against claimed skills.",
    widgets: [
      "What-If Counterfactual ML Sliders: Live Random Forest probability recalibration across CGPA, DSA rating, internships, backlogs, and certifications.",
      "Fastest Path to 75%+ ROI Optimizer: Ranks highest-impact actions to lift placement readiness.",
      "Live GitHub Proof-of-Work Verifier: Cross-checks public GitHub repositories against resume skills and exports a Verified Proof PDF."
    ],
    dataSource: "Live Random Forest inference (/api/predict) paired with verified GitHub REST API repository analysis (/api/verify-github).",
    howToUse: "Adjust the ML sliders to simulate profile upgrades, then enter your GitHub handle or repository URL to audit real code proof.",
    limitations: "GitHub verification inspects public repositories only; private repositories require making a demo repo public."
  },
  analytics: {
    id: "analytics",
    title: "5. Dataset & Roadmap (972-Record Synthetic Dataset + 6-Week Sprint)",
    purpose: "Placement analytics across a 972-record synthetic placement dataset, generated to demonstrate the pipeline, paired directly with your personalized 6-Week Strategic Placement Roadmap.",
    widgets: [
      "Department Filter & Dataset Year Selector (All Years, 2024, 2025, 2026).",
      "Placement Distribution & Salary Package Rankings: Highest and average LPA computed across dataset branches (peak 44.9 LPA in CSM, 44.6 LPA in AIML, 44.0 LPA in CSE).",
      "6-Week Strategic Placement Roadmap: Week-by-week interactive sprint deliverables covering DSA patterns, system design, core CS, and mock interviews."
    ],
    dataSource: "972-record synthetic placement dataset, generated to demonstrate the pipeline, paired with live personalized roadmap generation.",
    howToUse: "Compare your branch and CGPA bracket to the synthetic dataset distributions, then execute your 6-week roadmap milestones right below.",
    limitations: "Synthetic dataset trends provide statistical pipeline baselines; combine benchmark analysis with weekly roadmap execution."
  },
  resume: {
    id: "resume",
    title: "2. JD & Resume Tailor (1-Click JD Matcher + ATS Scanner)",
    purpose: "1-Click Job Description alignment engine that computes exact skill match %, adds missing keywords, generates Google X-Y-Z tailored bullets, exports 1-page ATS resumes, and audits uploaded PDF CVs.",
    widgets: [
      "1-Click Company JD Matcher: Compare Amazon, Deloitte, Google, or custom pasted JDs against your live profile for % match and missing skills.",
      "Auto-Tailored Google X-Y-Z Resume Copy & 1-Page ATS PDF Export.",
      "3 Custom Technical Rounds Extracted from JD: One-click launch straight into Live Coding & Viva Arena.",
      "PDF Upload & ATS Diagnostic Scanner: Identifies formatting traps and keyword gaps."
    ],
    dataSource: "Real-time skill extraction & match computation paired with Gemini structured ATS JSON analysis.",
    howToUse: "Select or paste a target company JD, click 'Add to my skills' or 'Ask DAS', export your 1-page tailored resume, or scan your PDF below.",
    limitations: "ATS scoring evaluates keyword and formatting hygiene; human interviewers evaluate technical depth during live rounds."
  },
  branches: {
    id: "branches",
    title: "Branches & Courses Intelligence",
    purpose: "Department-specific curriculum guides and placement statistics across CSE, IT, ECE, EEE, MECH, CIVIL, AIML, CSD, and CSM.",
    widgets: [
      "Department Overview Cards with Student Counts and Placement Ratios.",
      "Core Subjects Checklist (OS, DBMS, Networks, Microprocessors, CAD, Power Systems).",
      "Top Tech Hiring Recruiters by Branch."
    ],
    dataSource: "Derived from data/branches.json and the 972-record synthetic placement dataset, generated to demonstrate the pipeline.",
    howToUse: "Find your department to discover core academic subjects most frequently tested during campus technical rounds.",
    limitations: "Non-circuital branches (MECH, CIVIL) should focus on core departmental opportunities or follow the IT transition roadmap if targeting software roles."
  },
  defense: {
    id: "defense",
    title: "Project Defense Console",
    purpose: "Interactive technical viva and interview simulator designed to test how well a candidate can defend their project code and architecture.",
    widgets: [
      "Tough Interview Question Prompts (e.g. 'Why Redis over RabbitMQ?', 'How do you handle race conditions?', 'What happens if your database dies?').",
      "Architectural Defense Rubric: Tips on explaining trade-offs, bottlenecks, scalability, and security measures.",
      "'Practice Defending with Coach' Button: Pre-populates the chosen technical defense question into the AI chat."
    ],
    dataSource: "Real questions asked by hiring managers and tech leads during Tier-1 product company interviews.",
    howToUse: "Click through the defense questions for your project stack. Practice articulating trade-offs aloud, then verify your explanation with the AI Coach.",
    limitations: "Simulations focus on common architectural trade-offs; interviewers may ask deeper proprietary questions about your specific code."
  },
  roles: {
    id: "roles",
    title: "Role Intelligence & Target Pathways",
    purpose: "Comprehensive roadmap and requirement breakdown for top hiring profiles (SDE, Frontend, Backend, Data Engineer, Cloud/DevOps, AI/ML).",
    widgets: [
      "Role Cards with Market Demand Ratings and Average Package Ranges.",
      "Must-Have vs Good-to-Have Skill Trees.",
      "Interview Round Breakdown (Online Assessment -> Technical Round 1 -> Technical Round 2 -> HR/Managerial)."
    ],
    dataSource: "data/roles.json and current job market competencies.",
    howToUse: "Select your target role. Verify that your skills and projects align with the 'Must-Have' criteria before applying to engineering roles.",
    limitations: "Company expectations vary; Tier-1 product firms emphasize DSA and system design, while service firms may emphasize aptitude and domain basics."
  },
  missions: {
    id: "missions",
    title: "Career Mission Tracker",
    purpose: "Gamified milestone progression system turning the semester into manageable, rewarded objectives.",
    widgets: [
      "Mission Badges (e.g., 'LeetCode 50 Century', 'Flagship Deployer', 'Resume ATS 80+', 'Mock Master').",
      "Progress Trackers: Real-time status reflecting student checklist completions."
    ],
    dataSource: "Persistent user profile state in SQLite.",
    howToUse: "Complete weekly missions to build consistency and confidence leading up to the campus recruitment season.",
    limitations: "Badges track personal preparation discipline and effort; they serve as internal motivational milestones."
  },
  progress: {
    id: "progress",
    title: "My Progress Journey (Real Activity & Score Trend)",
    purpose: "Shows only real results the candidate actually earned in Pathfinder: hybrid readiness trend over time, best ATS score, Coding Arena average, Mock Interview average, Roadmap weeks checked off, and an activity timeline.",
    widgets: [
      "5 Live Summary Metrics: Latest ML Readiness %, Best ATS Score, Coding Arena Avg, Interview Avg, and Roadmap Weeks.",
      "Readiness Trend Line Chart plotted from real backend ML re-scores.",
      "Next Best Steps card linking straight to missing or low-scoring modules.",
      "Activity Timeline listing the latest 12 graded results with Clear History control."
    ],
    dataSource: "Private per-browser activity log (pathfinder_progress_log_v1_*) populated strictly from completed backend predictions, ATS scans, Coding Arena submissions, and graded interview answers — zero pre-filled or synthetic data.",
    howToUse: "Run your profile prediction, scan a resume, submit a Coding Arena round, or answer a mock interview question, then review your real trajectory here or ask DAS to audit your next best step.",
    limitations: "Tracks preparation progress stored locally in the active browser session; metrics stay blank until real actions are completed."
  },
  profile: {
    id: "profile",
    title: "Profile & Settings (Single Source of Truth)",
    purpose: "Candidate identity management and academic record editor (CGPA, backlogs, internships, coding, communication, target role).",
    widgets: [
      "Profile Edit Form with instant validation.",
      "Snapshot History: Timestamped log of previous probability calculations.",
      "CSV Export: Download historical assessment snapshots.",
      "Reset / Demo Mode: Load realistic sample profiles or reset local draft."
    ],
    dataSource: "Persistent SQLite database (`data/pathfinder_production.db`) linked to authenticated JWT or browser session ID.",
    howToUse: "Keep your CGPA, backlogs, and completed internships up to date. Every change dynamically recalculates your placement readiness probability across the platform.",
    limitations: "Data entered by the user is used for assessment modeling; accuracy of predictions depends on honest input values."
  }
};

export const getTabKnowledge = (tabId: string): TabKnowledge | undefined => {
  return SITE_KNOWLEDGE[tabId.toLowerCase()];
};
