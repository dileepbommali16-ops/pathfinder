import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { DashboardHeader, type TabId } from "@/components/dashboard/DashboardHeader";
import { HeroMetrics } from "@/components/dashboard/HeroMetrics";
import { SkillGapSection } from "@/components/dashboard/SkillGapSection";
import { RoadmapVisualizer, type RoadmapData } from "@/components/dashboard/RoadmapVisualizer";
import { CohortExplorer, type CohortAnalyticsData } from "@/components/dashboard/CohortExplorer";
import { ResumeStudio, type ResumeFeedbackData } from "@/components/dashboard/ResumeStudio";
import { RoleIntelligence } from "@/components/dashboard/RoleIntelligence";
import { BranchIntelligence } from "@/components/dashboard/BranchIntelligence";
import { SkillIntelligence } from "@/components/dashboard/SkillIntelligence";
import { ProfileSettings } from "@/components/dashboard/ProfileSettings";
import { OnePageResumeModal } from "@/components/dashboard/OnePageResumeModal";
import { CompanyPlacementRadar } from "@/components/dashboard/CompanyPlacementRadar";
import { MockInterviewConsole } from "@/components/dashboard/MockInterviewConsole";
import { JDCustomTailor } from "@/components/dashboard/JDCustomTailor";
import { LiveCodingInterviewArena } from "@/components/dashboard/LiveCodingInterviewArena";
import { WhatIfGitHubSimulator } from "@/components/dashboard/WhatIfGitHubSimulator";
import { SectionHeader } from "@/components/dashboard/SectionHeader";
import { MyProgressJourney } from "@/components/dashboard/MyProgressJourney";
import { Footer } from "@/components/dashboard/Footer";
import { SlideTransitionBar, WORKSPACE_SLIDES } from "@/components/ui/TitaniumPrimitives";
import { Loader2 } from "lucide-react";
import { API_BASE } from "@/lib/apiClient";
import { EMPTY_GUEST_PROFILE, DEFAULT_STUDENT_PROFILE, isProfileUnconfigured, type StudentProfileState } from "@/types/profile";
import { toast } from "sonner";
import type { PredictionView } from "./predictionCache";
import type { PresenterState } from "@/agent/presenterEngine";

type CohortFilters = {
  year: number;
  branch: string;
  gender: string;
  skill: string;
};

type ArenaCustomChallenge = {
  company: string;
  role: string;
  question: string;
  starterCode: string;
  expectedKeywords: string[];
};

type HomeDashboardProps = {
  reduceMotion: boolean | null;
  isGlobalServerWakingUp: boolean;
  isServerWakingUp: boolean;
  activeTab: TabId;
  setActiveTab: React.Dispatch<React.SetStateAction<TabId>>;
  username: string;
  email: string;
  userRole: string;
  handleLogout: () => void;
  presenterState: PresenterState;
  focusOnDas: boolean;
  setFocusOnDas: React.Dispatch<React.SetStateAction<boolean>>;
  isDasSpeaking: boolean;
  dasLayoutMode: "background" | "docked";
  isStageDockedOpen: boolean;
  isDemoProfile: boolean;
  profile: StudentProfileState;
  handleClearDemoProfile: () => void;
  handleLoadDemoProfile: () => void;
  prediction: PredictionView;
  handleAskCoach: (query: string, originTab?: string, cardContext?: string) => void;
  handleLaunchMockInterview: (companyName: string, roleTitle: string) => void;
  interviewWorkspace: "coding" | "mock";
  setInterviewWorkspace: React.Dispatch<React.SetStateAction<"coding" | "mock">>;
  setInterviewMode: React.Dispatch<React.SetStateAction<"company" | "defense">>;
  arenaCustomChallenge: ArenaCustomChallenge | null;
  interviewCompany: string;
  interviewRole: string;
  interviewMode: "company" | "defense";
  roadmap: RoadmapData | null;
  isRoadmapLoading: boolean;
  fetchRoadmap: () => Promise<void>;
  cohortAnalytics: CohortAnalyticsData | null;
  cohortFilters: CohortFilters;
  setCohortFilters: React.Dispatch<React.SetStateAction<CohortFilters>>;
  fetchCohortAnalytics: (filters?: CohortFilters) => Promise<void>;
  handleSummarizeCohort: () => Promise<void>;
  isSummarizingCohort: boolean;
  cohortInsight: { headline: string; summary: string; actions: string[] } | null;
  handleDownloadCSV: () => void;
  handleDownloadPDF: () => void;
  setProfile: React.Dispatch<React.SetStateAction<StudentProfileState>>;
  handleSaveProfile: (updated: StudentProfileState) => Promise<void>;
  setPrediction: React.Dispatch<React.SetStateAction<PredictionView>>;
  resumeFeedback: ResumeFeedbackData | null;
  handleAnalyzeResume: (file: File | null, text: string) => Promise<void>;
  isAnalyzingResume: boolean;
  handleDownloadResumePDF: () => Promise<void>;
  setShowOnePageResume: React.Dispatch<React.SetStateAction<boolean>>;
  showOnePageResume: boolean;
  unconfiguredPrediction: PredictionView;
  setArenaCustomChallenge: React.Dispatch<React.SetStateAction<ArenaCustomChallenge | null>>;
  handleUpdateTargetRole: (newRole: string) => void;
};

export const HomeDashboard: React.FC<HomeDashboardProps> = (props) => {
  const {
    reduceMotion,
    isGlobalServerWakingUp,
    isServerWakingUp,
    activeTab,
    setActiveTab,
    username,
    email,
    userRole,
    handleLogout,
    presenterState,
    focusOnDas,
    setFocusOnDas,
    isDasSpeaking,
    dasLayoutMode,
    isStageDockedOpen,
    isDemoProfile,
    profile,
    handleClearDemoProfile,
    handleLoadDemoProfile,
    prediction,
    handleAskCoach,
    handleLaunchMockInterview,
    interviewWorkspace,
    setInterviewWorkspace,
    setInterviewMode,
    arenaCustomChallenge,
    interviewCompany,
    interviewRole,
    interviewMode,
    roadmap,
    isRoadmapLoading,
    fetchRoadmap,
    cohortAnalytics,
    cohortFilters,
    setCohortFilters,
    fetchCohortAnalytics,
    handleSummarizeCohort,
    isSummarizingCohort,
    cohortInsight,
    handleDownloadCSV,
    handleDownloadPDF,
    setProfile,
    handleSaveProfile,
    setPrediction,
    resumeFeedback,
    handleAnalyzeResume,
    isAnalyzingResume,
    handleDownloadResumePDF,
    setShowOnePageResume,
    showOnePageResume,
    unconfiguredPrediction: UNCONFIGURED_PREDICTION,
    setArenaCustomChallenge,
    handleUpdateTargetRole,
  } = props;
  return (
    <div className="pathfinder-dashboard relative min-h-screen bg-transparent text-[#f8fafc] selection:bg-[#ffffff]/35 selection:text-[#f8fafc] font-sans overflow-x-hidden">
      {(isGlobalServerWakingUp || isServerWakingUp) && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 rounded-full border border-[#242429] bg-[#000000]/95 px-4 py-2 text-xs font-medium text-[#f8fafc] shadow-[0_4px_24px_rgba(0,0,0,0.8)] backdrop-blur-xl animate-in fade-in slide-in-from-top-2 duration-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#ffffff]" />
          <span>Connecting to backend — predictions will load automatically...</span>
        </div>
      )}

      {/* Top Header */}
      <DashboardHeader
        activeTab={activeTab}
        setActiveTab={(tab) => {
          window.dispatchEvent(new CustomEvent("das-cancel-tour"));
          setFocusOnDas(false);
          setActiveTab(tab);
        }}
        username={username}
        email={email}
        onLogout={handleLogout}
        userRole={userRole}
      />

      {/* Live PPT Presenter Pill (shown while DAS actively presents & spotlights sections in sync with speech) */}
      {presenterState.active && !focusOnDas && (
        <div
          data-das-ignore="true"
          className="fixed top-[72px] left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 rounded-full border border-[#5BC0DE]/40 bg-[#09090B]/95 px-4 py-1.5 text-xs text-[#FAFAFA] shadow-[0_8px_32px_rgba(0,0,0,0.65)] backdrop-blur-md"
        >
          <span className="h-2 w-2 rounded-full bg-[#5BC0DE] animate-pulse shrink-0" />
          <span className="font-semibold tracking-tight">DAS Presenting</span>
          <span className="text-[#8A8A92]">·</span>
          <span className="font-mono text-[11px] text-[#D4D4D8] truncate max-w-[200px] sm:max-w-xs">
            {presenterState.slideLabel}
            {presenterState.sectionLabel ? ` — ${presenterState.sectionLabel}` : ""}
          </span>
          {presenterState.totalSteps > 1 && (
            <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA] tabular-nums">
              {presenterState.stepIndex}/{presenterState.totalSteps}
            </span>
          )}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("das-cancel-tour"))}
            className="ml-1 rounded-full border border-white/[0.14] bg-[#141419] px-2.5 py-0.5 text-[10px] font-medium text-[#FAFAFA] hover:bg-[#1E1E26] transition-colors cursor-pointer"
          >
            Stop
          </button>
        </div>
      )}

      {/* Main Container (reserves right stage width only in docked mode on xl: 1280px+) */}
      <main
        className={`relative z-10 mx-auto w-full px-4 pt-7 pb-[var(--das-hud-reserve,16rem)] sm:px-6 lg:px-8 lg:pt-9 transition-[padding] duration-200 ${dasLayoutMode === "docked" && isStageDockedOpen && !focusOnDas
          ? "max-w-[1920px] xl:pr-[396px] 2xl:pr-[436px]"
          : "max-w-[1760px]"
          }`}
      >
        {!focusOnDas && (
          <div className="space-y-4 pb-7">

            {isDemoProfile && !isProfileUnconfigured(profile) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[#0D0D12]/95 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-white/[0.16] bg-[#16161E] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[#FAFAFA]">
                    Demo Profile (Sample)
                  </span>
                  <span className="text-[#A1A1AA]">
                    Viewing pre-loaded sample data across predictions, JD matching &amp; coding
                    rounds.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleClearDemoProfile}
                  className="pf-btn-secondary inline-flex h-8 shrink-0 items-center rounded-lg px-3 text-xs font-medium cursor-pointer"
                >
                  Clear &amp; enter my details
                </button>
              </div>
            )}

            {isProfileUnconfigured(profile) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[#0D0D12]/95 px-4 py-3 text-xs">
                <span className="text-[#A1A1AA]">
                  Profile unconfigured — enter your CGPA &amp; branch in Profile Settings or load
                  sample data to preview predictions.
                </span>
                <button
                  type="button"
                  onClick={handleLoadDemoProfile}
                  className="pf-btn-secondary inline-flex h-8 shrink-0 items-center rounded-lg px-3 text-xs font-medium cursor-pointer"
                >
                  Load Demo Profile
                </button>
              </div>
            )}
          </div>
        )}
        <div
          className={`transition-[opacity,filter] duration-300 ${focusOnDas
            ? "opacity-[0.12] blur-[2px] pointer-events-none select-none"
            : dasLayoutMode === "background" && isDasSpeaking
              ? "opacity-70 pointer-events-auto"
              : "opacity-100 pointer-events-auto"
            }`}
        >
          <AnimatePresence mode="wait" initial={false}>
            {/* TAB 1: OVERVIEW (Top 3 Core Sections Only — Clean & Decluttered) */}
            {activeTab === "overview" && (
              <motion.div
                key="overview"
                data-slide-theme="dashboard-black-plum"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <section
                  id="career-readiness-assessment"
                  data-das-id="hero-metrics"
                  className="space-y-6"
                >
                  <SectionHeader
                    title="Placement Readiness Overview"
                    description="Real-time placement probability and primary eligibility benchmark"
                    badge="1 of 3 · Readiness"
                    accent="cyan"

                  />
                  <HeroMetrics
                    username={username}
                    chance={prediction.chance}
                    label={prediction.label}
                    tone={prediction.tone}
                    layoutMode={dasLayoutMode}
                    apiBase={API_BASE}
                    onNavigateTab={setActiveTab}
                    onAskCoach={handleAskCoach}
                  />
                </section>

                <section id="career-skill-gap" data-das-id="skill-gap" className="space-y-6">
                  <SectionHeader
                    title="Target Role Skill Gap Analysis"
                    description="Direct alignment of your competencies against reference hiring cutoffs for your chosen domain"
                    badge="2 of 3 · Skill Gaps"
                    accent="amber"
                  />
                  <div id="skill-gap-matrix">
                    <SkillGapSection
                      strengths={prediction.strengths}
                      priorities={prediction.priorities}
                      breakdown={prediction.breakdown}
                      onAskCoach={handleAskCoach}
                      apiBase={API_BASE}
                    />
                  </div>
                </section>

                <section id="career-company-radar" data-das-id="company-radar" className="space-y-6">
                  <SectionHeader
                    title="Target Company Placement Radar"
                    description="Estimated profile fit compared against reference campus cutoff benchmarks and standard interview rubrics"
                    badge="3 of 3 · Company Radar"
                    accent="accent"
                    helperLabel="Industry reference benchmarks for Google, Razorpay, Amazon, and TCS Digital"
                  />
                  <div id="placement-radar">
                    <CompanyPlacementRadar
                      profile={profile}
                      predictionChance={prediction.chance}
                      onLaunchMockInterview={handleLaunchMockInterview}
                      onAskCoach={handleAskCoach}
                    />
                  </div>
                </section>
              </motion.div>
            )}

            {/* TAB: INTERVIEW (3. Live Coding & Viva Arena / Company & Project Defense) */}
            {activeTab === "interview" && (
              <motion.div
                key="interview"
                data-slide-theme="dashboard-black-plum"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-8"
              >
                <div className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#0B0B0F]/85 p-4 sm:flex-row sm:items-center sm:px-6">
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#8A8A92]">
                      Interview Simulator Workspace
                    </span>
                    <p className="mt-0.5 text-xs text-[#A1A1AA]">
                      Switch between live 11-language coding rounds and structured STAR / project
                      architecture defense.
                    </p>
                  </div>
                  <div
                    role="tablist"
                    aria-label="Interview workspace mode"
                    className="inline-flex shrink-0 items-center rounded-xl border border-white/[0.1] bg-black/60 p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={interviewWorkspace === "coding"}
                      onClick={() => setInterviewWorkspace("coding")}
                      className={`h-9 rounded-lg px-4 text-xs font-medium transition-colors cursor-pointer ${interviewWorkspace === "coding"
                        ? "bg-[#FAFAFA] text-[#09090B]"
                        : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                        }`}
                    >
                      Live Coding &amp; Viva
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={interviewWorkspace === "mock"}
                      onClick={() => setInterviewWorkspace("mock")}
                      className={`h-9 rounded-lg px-4 text-xs font-medium transition-colors cursor-pointer ${interviewWorkspace === "mock"
                        ? "bg-[#FAFAFA] text-[#09090B]"
                        : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                        }`}
                    >
                      Company &amp; Project Defense
                    </button>
                  </div>
                </div>

                {interviewWorkspace === "coding" ? (
                  <div id="coding-arena-panel">
                    <LiveCodingInterviewArena
                      profile={profile}
                      apiBase={API_BASE}
                      customChallenge={arenaCustomChallenge}
                      onAskCoach={(q) => handleAskCoach(q, "interview", "Live Coding & Voice Viva Arena")}
                    />
                  </div>
                ) : (
                  <div id="mock-interview-panel">
                    <MockInterviewConsole
                      profile={profile}
                      initialCompany={interviewCompany}
                      initialRole={interviewRole}
                      initialMode={interviewMode}
                      onNavigateTab={(tab) => setActiveTab(tab as TabId)}
                      onAskCoach={handleAskCoach}
                    />
                  </div>
                )}
              </motion.div>
            )}

            {/* TAB 3: SKILLS */}
            {activeTab === "skills" && (
              <motion.div
                key="skills"
                data-slide-theme="dashboard-black-plum"
                data-das-id="roadmap-visualizer"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <div id="skills-sprint-roadmap">
                  <RoadmapVisualizer
                    roadmap={roadmap}
                    isLoading={isRoadmapLoading}
                    onRegenerate={fetchRoadmap}
                  />
                </div>
                <SkillIntelligence
                  apiBase={API_BASE}
                  selectedYear={profile.graduationYear || 2026}
                  selectedBranch={profile.branch || "All"}
                  onAskCoach={handleAskCoach}
                  onNavigateTab={setActiveTab}
                />
              </motion.div>
            )}

            {/* TAB 4: BRANCHES */}
            {activeTab === "branches" && (
              <motion.div
                key="branches"
                data-slide-theme="dashboard-black-plum"
                data-das-id="branch-intelligence"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <BranchIntelligence
                  apiBase={API_BASE}
                  selectedYear={profile.graduationYear || 2026}
                  currentBranch={profile.branch || "CSE"}
                  onAskCoach={handleAskCoach}
                  onNavigateTab={setActiveTab}
                />
              </motion.div>
            )}

            {/* SLIDE 05: DATASET & ROADMAP (Personal 6-Week Sprint FIRST -> 972-Record Synthetic Dataset Explorer) */}
            {activeTab === "analytics" && (
              <motion.div
                key="analytics"
                data-slide-theme="dashboard-black-plum"
                data-das-id="cohort-explorer"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <section id="sprint-roadmap" data-das-section="sprint-roadmap" className="space-y-6">
                  <RoadmapVisualizer
                    roadmap={roadmap}
                    isLoading={isRoadmapLoading}
                    onRegenerate={fetchRoadmap}
                  />
                </section>
                <section id="cohort-explorer" data-das-section="dataset-analytics" className="space-y-6">
                  <CohortExplorer
                    analytics={cohortAnalytics}
                    filters={cohortFilters}
                    onFilterChange={(newFilters) => {
                      setCohortFilters(newFilters);
                      void fetchCohortAnalytics(newFilters);
                    }}
                    onSummarizeAI={handleSummarizeCohort}
                    isSummarizing={isSummarizingCohort}
                    aiInsight={cohortInsight}
                    onDownloadCSV={handleDownloadCSV}
                    onDownloadPDF={handleDownloadPDF}
                  />
                </section>
              </motion.div>
            )}

            {/* SLIDE 06: MY PROGRESS JOURNEY (real user activity only) */}
            {activeTab === "progress" && (
              <motion.div
                key="progress"
                data-slide-theme="dashboard-black-plum"
                data-das-id="progress-journey"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <MyProgressJourney
                  currentChance={prediction.chance}
                  currentLabel={prediction.label}
                  onNavigateTab={(tab) => {
                    if (tab === "mock-interview" || tab === "defense") {
                      setInterviewMode(tab === "defense" ? "defense" : "company");
                      setInterviewWorkspace("mock");
                      setActiveTab("interview");
                    } else {
                      setActiveTab(tab as TabId);
                    }
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onAskCoach={(q) => handleAskCoach(q, "progress", "My Progress Journey")}
                />
              </motion.div>
            )}

            {/* PROFILE & SETTINGS (Top-right user profile badge — not Slide 07) */}
            {activeTab === "profile" && (
              <motion.div
                key="profile"
                data-slide-theme="dashboard-black-plum"
                data-das-id="profile-settings"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <ProfileSettings
                  profile={profile}
                  onSaveProfile={handleSaveProfile}
                  onResetToDefaults={() => {
                    const isGuestSession =
                      (email || profile.email || "").toLowerCase() === "guest@pathfinder.ai";
                    if (isGuestSession) {
                      const cleanGuest = {
                        ...EMPTY_GUEST_PROFILE,
                        email: email || "guest@pathfinder.ai",
                      };
                      setProfile(cleanGuest);
                      localStorage.setItem("pathfinder_profile_draft", JSON.stringify(cleanGuest));
                      setPrediction(UNCONFIGURED_PREDICTION);
                      toast.info("Guest workspace reset to unconfigured state.");
                      return;
                    }
                    setProfile(DEFAULT_STUDENT_PROFILE);
                    void handleSaveProfile(DEFAULT_STUDENT_PROFILE);
                  }}
                  onGoToDashboard={() => {
                    setActiveTab("overview");
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  apiBase={API_BASE}
                />
              </motion.div>
            )}

            {/* SLIDE 02: JD & RESUME LAB (Audit actual Resume FIRST -> Tailor to Target JD SECOND) */}
            {activeTab === "resume" && (
              <motion.div
                key="resume"
                data-slide-theme="dashboard-black-plum"
                data-das-id="resume-lab"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <section id="ats-resume-studio" data-das-section="ats-resume-studio" className="space-y-6">
                  <ResumeStudio
                    feedback={resumeFeedback}
                    onAnalyze={handleAnalyzeResume}
                    isLoading={isAnalyzingResume}
                    onDownloadFeedbackPDF={handleDownloadResumePDF}
                    onApplyResumeSkills={(skills) => {
                      const updatedSkills = Array.from(
                        new Set([...(profile.technicalSkills || []), ...skills])
                      );
                      const merged = { ...profile, technicalSkills: updatedSkills, skills: updatedSkills };
                      setProfile(merged);
                      void handleSaveProfile(merged);
                    }}
                  />
                </section>
                <section id="jd-custom-tailor" data-das-section="jd-custom-tailor" className="space-y-6">
                  <JDCustomTailor
                    profile={profile}
                    apiBase={API_BASE}
                    onAskCoach={(q) => handleAskCoach(q, "resume", "JD & Resume Lab")}
                    onAddSkillsToProfile={(newSkills) => {
                      const updatedSkills = Array.from(
                        new Set([...(profile.technicalSkills || []), ...newSkills])
                      );
                      const merged = { ...profile, technicalSkills: updatedSkills, skills: updatedSkills };
                      setProfile(merged);
                      void handleSaveProfile(merged);
                    }}
                    onOpenOnePageResume={() => setShowOnePageResume(true)}
                    onLaunchInCodingArena={(challenge) => {
                      setArenaCustomChallenge(challenge);
                      setInterviewWorkspace("coding");
                      setActiveTab("interview");
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  />
                </section>
              </motion.div>
            )}

            {/* SLIDE 04: WHAT-IF & GITHUB PROOF */}
            {activeTab === "projects" && (
              <motion.div
                key="projects"
                data-slide-theme="dashboard-black-plum"
                data-das-id="what-if-github"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
                className="space-y-16 sm:space-y-20"
              >
                <WhatIfGitHubSimulator
                  profile={{
                    ...profile,
                    atsScore:
                      (resumeFeedback?.score && resumeFeedback.score > 0
                        ? resumeFeedback.score
                        : profile.atsScore) ?? undefined,
                  }}
                  baselineChance={prediction.chance ?? undefined}
                  apiBase={API_BASE}
                  onAskCoach={(q) => handleAskCoach(q, "projects", "What-If & GitHub Proof")}
                />
              </motion.div>
            )}

            {/* ROLES */}
            {activeTab === "roles" && (
              <motion.div
                key="roles"
                data-slide-theme="dashboard-black-plum"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.12 }}
              >
                <RoleIntelligence
                  currentProfile={profile}
                  onUpdateTargetRole={handleUpdateTargetRole}
                  onNavigateTab={setActiveTab}
                  onAskCoach={handleAskCoach}
                  apiBase={API_BASE}
                />
              </motion.div>
            )}

          </AnimatePresence>
        </div>

        {/* 1-Page ATS Engineering Resume Modal */}
        <OnePageResumeModal
          isOpen={showOnePageResume}
          onClose={() => setShowOnePageResume(false)}
          profile={profile}
          onOpenProfile={() => {
            setShowOnePageResume(false);
            setActiveTab("profile");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />

        {/* 6-Slide Workspace Switcher Pager */}
        {!focusOnDas && WORKSPACE_SLIDES.some((s) => s.id === activeTab) && (
          <SlideTransitionBar
            activeSlideId={activeTab}
            onSelectSlide={(tab) => {
              window.dispatchEvent(new CustomEvent("das-cancel-tour"));
              setActiveTab(tab);
            }}
          />
        )}
      </main>

      {/* Global Footer (full-bleed border, edge-aligned with header & workspace) */}
      {!focusOnDas && (
        <Footer
          onNavigateTab={(tab) => {
            window.dispatchEvent(new CustomEvent("das-cancel-tour"));
            setActiveTab(tab);
          }}
        />
      )}
    </div>
  );
};
