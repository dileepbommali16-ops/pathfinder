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
    title: "01 Overview — Placement Readiness & Company Radar",
    purpose: "Shows where you genuinely stand before campus drives begin: your live hybrid ML placement readiness score, 5-axis skill gap telemetry, and Target Company Placement Radar.",
    widgets: [
      "Hero Metrics: Live Placement Readiness Probability Gauge (0-100%), Readiness Tier Badge, and Quick Stats.",
      "5-Axis Skill Gap Telemetry: Academic index (CGPA), Coding/DSA proficiency, Communication confidence, Practical internship experience, and Backlog eligibility penalty.",
      "Target Company Placement Radar: Benchmarks your eligibility against Google, Razorpay, Amazon, TCS Digital, and Salesforce."
    ],
    dataSource: "Hybrid score: Random Forest with measured cross-validation accuracy on a 972-record synthetic placement dataset, generated to demonstrate the pipeline; 5 features: cgpa, backlogs, internships, communication_score, coding_score — 35% weight, blended with an evidence rubric (65% weight: projects, skills, GitHub, LeetCode, certifications, ATS). Input values come from your active Student Profile.",
    howToUse: "Inspect your readiness gauge, check which axis holds you back, and see which target company cutoffs you currently clear or miss.",
    limitations: "The percentage score is a statistical probability estimation based on synthetic dataset distributions and evidence rubric weights, not a job guarantee."
  },
  interview: {
    id: "interview",
    title: "03 Coding & Viva Arena",
    purpose: "Simulates real technical hiring rounds where passing code alone isn't enough — you write & compile code in 11 languages AND verbally defend time/space complexity and system trade-offs.",
    widgets: [
      "Split-Screen 11-Language Live Coding & Voice Viva Arena: Write and run real code (C, C++, Python, Java, JS, TS, SQL, Go, Rust, C#, PHP), defend complexity via voice or text, and earn strict Hiring Committee verdicts.",
      "Company Mock Interview & STAR Project Defense: Practice Razorpay, Google, TCS, Amazon, and architecture trade-off rounds.",
      "Multi-Vector Honest Scorecard: Overall %, Technical Depth, Communication, Problem Solving, Keyword Coverage, and Critical Feedback (empty or non-answers always score 0)."
    ],
    dataSource: "Live sandboxed 11-language compiler execution paired with strict zero-fake Gemini technical evaluation.",
    howToUse: "Run your working solution in the compiler, explain time/space complexity in your own words, and submit for an honest hiring verdict.",
    limitations: "Empty starter templates, compile errors, or wrong outputs never pass."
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
    title: "05 Dataset & Roadmap",
    purpose: "Replaces aimless studying with a checkable 6-Week Strategic Placement Sprint Roadmap first, backed by the 972-record synthetic placement dataset benchmark explorer.",
    widgets: [
      "6-Week Strategic Placement Sprint Roadmap: Interactive week-by-week checklist covering DSA patterns, Core CS, System Design, Projects, Resume, and Mock Interviews.",
      "Dataset Filters & Salary Rankings: Filter across 972 synthetic records by Year (2024–2026), Branch, Gender, and Skill Domain with CSV and PDF exports."
    ],
    dataSource: "Personalized 6-week roadmap generation paired with the 972-record synthetic placement dataset, generated to demonstrate the pipeline.",
    howToUse: "Check off your active weekly roadmap tasks first, then filter your branch and graduation year below to benchmark salary and placement distributions.",
    limitations: "Synthetic dataset trends provide statistical pipeline baselines, not institutional placement records."
  },
  resume: {
    id: "resume",
    title: "02 JD & Resume Lab",
    purpose: "Fixes the #1 reason student resumes get filtered out before human review: scan your PDF or resume text for real ATS score diagnostics first, then tailor bullets to any target company JD.",
    widgets: [
      "ATS Resume Studio PDF Scanner: Drag-and-drop PDF or paste text for an honest 0-100 ATS diagnostic, strengths, critical fixes, and missing keywords.",
      "Target Company JD Matcher & Tailor: Compare Amazon, Deloitte, Google, or custom JDs against your profile, generate Google X-Y-Z bullets, and export a 1-page ATS PDF.",
      "Reference Technical Practice Rounds: Launch curated practice prompts straight into Slide 03 Coding & Viva Arena."
    ],
    dataSource: "Gemini structured ATS JSON analysis paired with real-time 40-technology JD keyword matching.",
    howToUse: "Scan your current resume first to uncover formatting and impact gaps, then match against a target company JD and export your tailored 1-page ATS PDF.",
    limitations: "ATS scoring evaluates keyword and formatting hygiene; human interviewers evaluate live technical depth."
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
