# Pathfinder Platform Guide & System Knowledge

## 1. What Pathfinder Is (In 5 Lines)
1. Pathfinder is an AI-powered placement readiness workbench designed for undergraduate engineering students.
2. It solves the problem of generic, one-size-fits-all career guidance by evaluating individual academic and technical metrics.
3. It helps students understand their placement readiness through transparent machine learning rather than guesswork.
4. It provides 6 focused workspace slides: Overview, JD & Resume Lab, Coding & Viva Arena, What-If & GitHub Proof, Dataset & Roadmap, and My Progress (plus Profile & Settings).
5. It is built for students and mentors preparing for software and core engineering placements.

---

## 2. Core Features (Plain Language Guide)

### 1. Onboarding Wizard
- **What it does**: A friendly multi-step intake flow that collects the student's branch, graduation year, target role (e.g., SDE, Data Analyst, Cloud DevOps), current CGPA, active backlogs, internships, and self-assessed coding & communication ratings.
- **How a student uses it**: Students complete it upon first signing up or can re-run it at any time from Profile & Settings.
- **Result they get**: Initializes their student profile, baseline readiness score, and custom dashboard recommendations.

### 2. Readiness Command (Overview Tab)
- **What it does**: The central command deck displaying an animated 0-100% Placement Readiness score gauge alongside 5 core vectors (CGPA, Coding/DSA, Internships, Communication, Backlog status).
- **How a student uses it**: Students glance here daily to inspect their standing, see which vector is holding them back, and click direct action buttons.
- **Result they get**: A clear, instantaneous diagnostic of candidate tier (e.g., "Strong Candidate Profile" vs "Needs Focus & Acceleration") and prioritized next steps.

### 3. 6-Week Milestone Roadmap
- **What it does**: Converts the student's target role requirements into a structured, semester-friendly 6-week preparation roadmap with actionable weekly milestones.
- **How a student uses it**: Students navigate week-by-week, reviewing curated focus areas (Week 1: Core Fundamentals & DSA patterns, through Week 6: Mock interviews and behavioral prep).
- **Result they get**: A clear day-by-day study schedule eliminating confusion on what to study next.

### 4. AI Career Coach
- **What it does**: An intelligent, bilingual (English, Telugu script, and Roman Telugu/Tenglish) conversational mentor powered by Google Gemini.
- **How a student uses it**: Students type or speak their doubts, ask for project plans, request mock interview feedback, or seek honest motivation.
- **Result they get**: Instant, empathetic, context-aware answers tailored to their active screen, target branch, and actual skill level.

### 5. What-If ML Simulator & Live GitHub Proof-of-Work (Slide 04)
- **What it does**: Interactive Random Forest counterfactual ML sliders (simulate CGPA, DSA, communication, internships, projects, and backlogs in real time), Fastest Path to 75%+ Tier-1 ROI Optimizer, Live GitHub Proof-of-Work Audit, and Verified Proof PDF export.
- **How a student uses it**: Drag counterfactual sliders to see exact placement probability lift, enter a public GitHub username to verify claimed resume skills against real repos/commits, and export a Verified Proof PDF.
- **Result they get**: Actionable ROI clarity on what moves readiness fastest plus verifiable proof-of-work for technical recruiters.

### 6. Placement Dataset Analytics
- **What it does**: An interactive data explorer displaying distributions across a 972-record synthetic placement dataset, generated to demonstrate the pipeline, across 9 engineering branches and years 2024–2026.
- **How a student uses it**: Students filter by branch, dataset year, and status to view placement percentages, average salary packages (LPA), and CGPA bands.
- **Result they get**: Interactive statistical distributions showing how profile factors correlate with placement outcomes in the synthetic dataset.

### 7. ATS Resume Studio
- **What it does**: An instant resume analysis tool that inspects resume text for applicant tracking system (ATS) compatibility, strong action verbs, quantifiable metrics, and missing keywords for the student's target role.
- **How a student uses it**: Students paste their resume markdown/text or upload their CV for an immediate score audit.
- **Result they get**: An ATS score out of 100 with line-by-line rewrite suggestions that highlight business and engineering impact.

### 8. Branches and Courses (Branch Intelligence)
- **What it does**: A comparative intelligence module benchmarking placement rates, core hiring companies, and top technical roles across 9 engineering branches (CSE, IT, AIML, CSD, CSM, ECE, EEE, Mech, Civil).
- **How a student uses it**: Students switch between branch tabs to compare average packages, placed percentages, and industry recruiting sectors.
- **Result they get**: Contextual clarity on how their specific discipline compares across dataset benchmarks.

### 9. Project Defense (Viva Simulator)
- **What it does**: Simulates a high-pressure technical interview / viva defense for candidate portfolio projects.
- **How a student uses it**: Students select a project and answer challenging questions posed by an AI technical interviewer (e.g., architectural trade-offs, scalability bottlenecks, failure modes).
- **Result they get**: Honest feedback on their project explanations, exposing conceptual blind spots before actual company interviews.

### 10. Profile & Settings
- **What it does**: The central management hub for student credentials, target preferences, data export, and account settings.
- **How a student uses it**: Students update their latest semester CGPA, newly cleared backlogs, or completed internships.
- **Result they get**: Automatic recalculation of their readiness score and updated roadmap recommendations across the entire platform.

---

## 3. How the AI Works (Simple & Transparent)

### Hybrid Readiness Scoring (Random Forest + Evidence Rubric)
- **Algorithm**: A hybrid score blending a calibrated `RandomForestClassifier` (120 decision trees, cross-validated score on the 972-record synthetic placement dataset — 35% weight) with an evidence rubric (65% weight).
- **Random Forest Inputs (5 Numeric Features, 35% weight)**:
  1. `cgpa`: Academic performance on a 10.0 scale.
  2. `backlogs`: Count of active uncleared academic backlogs.
  3. `internships`: Number of completed industry or research internships.
  4. `communication_score`: Rated on a 1.0 - 10.0 scale.
  5. `coding_score`: Rated on a 1.0 - 10.0 scale.
- **Evidence Rubric Inputs (65% weight)**: Also evaluates `projects_count` (projects), `skills`, `github_url` (GitHub), `leetcode_url` (LeetCode), `certifications`, `ats_score` (ATS), `github_verified_score`, `tenth_percentage`, `twelfth_percentage`, and `target_role`.
- **Output**: A calibrated probability percentage from 0% to 100%, candidate categorization (e.g., "Strong Candidate Profile", "Solid Foundation", "Needs Focus & Acceleration"), and prioritized strengths/weaknesses.
- **What the score means**: It indicates a statistical readiness estimate derived from the synthetic dataset.
- **Its limits**: It is a mathematical estimate based on synthetic training patterns; it cannot account for real-time interview day nerves, company hiring freezes, or niche interpersonal fit.

### DAS Live Voice Agent & AI Coach (Conversational Mentor)
- Powered by Google Gemini (`gemini-3.8-live` locked to the male Puck voice for real-time audio/tools, with `gemini-3.1-flash-lite` / `gemini-3.8-flash` REST fallback).
- Uses real multi-turn conversation memory (last 12 turns) and is dynamically grounded in Pathfinder's 6 active slides, Profile & Settings, and the 972-record synthetic placement dataset.
- Evaluates the student's active screen context so answers are tailored directly to what the student is looking at.

### Unified Data Tools
- Both the dashboard and the AI coach read from the exact same single source of truth (`backend/data_service.py`), ensuring that numbers, percentages, and catalog titles never contradict each other.

---

## 4. How Data Flows

```
[Student Signs In / Guest Demo]
           │
           ▼
[Inputs/Updates Profile in Onboarding or Settings]
           │
           ▼
[FastAPI Backend /api/predict or /api/profile]
           │
           ├──► [Hybrid Engine (Random Forest + Evidence Rubric) calculates Readiness %]
           │
           ├──► [SQLite WAL Database persists profile]
           │
           ▼
[Dashboard Updates Gauge, 5 Vectors, and Roadmap]
           │
           ▼
[AI Coach Console reads Profile, Active Screen, and Knowledge]
           │
           ▼
[Context-Aware Gemini LLM Generates Tailored Guidance]
```

---

## 5. Honest Data Disclosure
- **Synthetic Placement Dataset**: 972-record synthetic placement dataset, generated to demonstrate the pipeline (`data/placement_records.csv`), mapped across 9 engineering disciplines (CSE, IT, AIML, CSD, CSM, ECE, EEE, Mech, Civil) for 2024–2026 (324 rows per year, 108 per branch) — not real placement records.
- **Estimate Disclaimer**: All predictions, readiness percentages, and salary tier forecasts are statistical estimations for self-improvement and preparation, not guarantees of employment.

---

## 6. Tech Stack
- **Frontend**: React 19, TypeScript, Vite 7, Tailwind CSS v4, Lucide Icons, Recharts, Framer Motion, and ThreeUI WebGL shader canvases.
- **Backend**: Python 3.11, FastAPI, Uvicorn, and Pydantic v2 with modular API routers.
- **Database & Cache**: SQLite in Write-Ahead Logging (WAL) mode with connection pooling and in-memory LRU caching.
- **AI & ML**: Scikit-Learn `RandomForestClassifier`, Google Gemini (`gemini-3.8-live` Puck voice + `gemini-3.1-flash-lite` / `gemini-3.8-flash`).
- **Hosting**: Vercel for the client Single Page Application (SPA), Render for the backend API web service, and automated GitHub Actions CI.

---

## 7. 10 Frequently Asked Questions (FAQs)

### Q1: Is a high readiness score a guarantee of getting placed?
**Answer**: No. The readiness score is a demo estimate from a model trained on a 972-record synthetic dataset (5-fold stratified cross-validation accuracy measured live at startup and exposed on `/api/health` under `ml_service.baseline_accuracy_percent`, a dataset-level baseline), not on historical placement records. Real placement depends on your live coding performance, company test cutoffs, interview performance, and current job market demand.

### Q2: How is the placement probability score calculated?
**Answer**: It computes a hybrid score blending a cross-validated Random Forest score on the 972-record synthetic placement dataset (5 numeric features: `cgpa`, `backlogs`, `internships`, `communication_score`, `coding_score` — 35% weight) with an evidence rubric (65% weight checking projects, skills, GitHub, LeetCode, certifications, ATS, 10th/12th %, and target role).

### Q3: Where does the student data come from?
**Answer**: Pathfinder uses a 972-record synthetic placement dataset, generated to demonstrate the pipeline across 9 engineering branches (2024–2026) — not real placement records.

### Q4: Does the AI Coach have access to my profile without me repeating it?
**Answer**: Yes. When you chat with the coach, the backend automatically provides your active profile (branch, CGPA, target role, readiness score) and current dashboard screen into the model's context.

### Q5: Can students from non-CS branches (like ECE, Mech, Civil) use Pathfinder?
**Answer**: Absolutely. Pathfinder supports 9 branches, offering branch-specific placement analytics and hardware/IoT/embedded project blueprints alongside software architectures.

### Q6: Can a student manipulate their score by entering false numbers?
**Answer**: While students can adjust their profile values to simulate scenarios (via the What-If Simulator), real hiring processes verify academic transcripts directly. The score is meant as an honest self-assessment diagnostic.

### Q7: How does Slide 04 (What-If & GitHub Proof) help improve my placement odds?
**Answer**: Slide 04 lets you drag interactive Random Forest sliders (CGPA, Coding, Communication, Internships, Projects, Backlogs) to simulate exact readiness lift, run the Fastest Path to 75%+ Tier-1 ROI Optimizer, audit any live GitHub username or repo for proof-of-work authenticity, and export a Verified Proof PDF.

### Q8: Does Pathfinder store or leak student passwords?
**Answer**: No. Pathfinder uses PBKDF2-SHA256 password hashing, secure JWT tokens, session isolation, and strict OWASP security headers. Passwords are never stored in plain text.

### Q9: Does Pathfinder replace human mentors or teachers?
**Answer**: Not at all. It acts as a practice workbench to assist mentors and teachers by giving each student 24/7 personalized practice, roadmap clarity, and project mentorship at zero marginal cost.

### Q10: Can I use Pathfinder for free without signing up?
**Answer**: Yes. Pathfinder features an instant Guest Demo mode and one-click New Student Wizard with no credit card or mandatory OAuth required.
