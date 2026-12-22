import React, { useState, useEffect, useRef, useCallback, startTransition } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { DashboardHeader, TabId } from "@/components/dashboard/DashboardHeader";
import { HeroMetrics } from "@/components/dashboard/HeroMetrics";
import { SkillGapSection } from "@/components/dashboard/SkillGapSection";
import { RoadmapVisualizer, RoadmapData } from "@/components/dashboard/RoadmapVisualizer";
import type { Message } from "@/components/dashboard/AICoachConsole";
import { useScreenWatcher } from "@/hooks/useScreenWatcher";
import { CohortExplorer, CohortAnalyticsData } from "@/components/dashboard/CohortExplorer";
import { ResumeStudio, ResumeFeedbackData } from "@/components/dashboard/ResumeStudio";
import { SignInPage } from "@/components/auth/SignInPage";
import { ComputeLandingPage } from "@/components/landing/ComputeLandingPage";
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
import {
  StudentProfileState,
  DEFAULT_STUDENT_PROFILE,
  DEMO_GUEST_PROFILE,
  EMPTY_GUEST_PROFILE,
  isProfileUnconfigured,
  pickCandidateFullName,
  buildInitialProfileFromStorage,
} from "@/types/profile";
import { SectionHeader } from "@/components/dashboard/SectionHeader";
import { FALLBACK_COHORT_ANALYTICS } from "@/lib/fallbackData";
import { recordProgressEvent, PROGRESS_UPDATED_EVENT } from "@/lib/progressTracker";
import {
  startSessionMonitor,
  recordSlideVisit,
  clearSessionMonitor,
  getActivitySnapshot,
} from "@/lib/activityMonitor";
import { MyProgressJourney } from "@/components/dashboard/MyProgressJourney";
import { getCareerAgentResponse, buildRagGeminiSystemPrompt } from "@/lib/careerAgent";
import { geminiLive } from "@/agent/geminiLive";
import { audioEngine } from "@/agent/audioIO";
import { presenterEngine, PresenterState } from "@/agent/presenterEngine";
import {
  handleAuthLoginDetected,
  setServerIsOwner,
  initAuthMode,
  getUserRole,
  toHonorificKey,
  getRememberedGuestName,
  clearRememberedGuestName,
} from "@/lib/auth";
import { Loader2 } from "lucide-react";
import {
  getApiBase,
  API_BASE,
  fetchWithTimeout,
  api,
  getSessionId,
  createSecureSessionId,
  getToken,
  setToken,
  clearToken,
} from "@/lib/apiClient";
import { getTabKnowledge } from "@/lib/siteKnowledge";
import { Footer } from "@/components/dashboard/Footer";
import { DAS_LAYOUT, DasLayoutMode } from "@/agent/AgentLayout";
import { SlideTransitionBar, WORKSPACE_SLIDES } from "@/components/ui/TitaniumPrimitives";
import { toast } from "sonner";
import { getDeviceKey } from "@/lib/auth";

export interface HomeProps {
  initialTab?: TabId;
  initialAuthView?: "landing" | "login";
}

const PREDICTION_PENDING_LABEL = "Calculating ML score...";
const PREDICTION_WAKING_LABEL = "ML server waking up";
const DEMO_SAMPLE_LOADING_LABEL = "Sample profile, live model loading";

interface PredictionView {
  chance: number | null;
  label: string;
  tone: "strong" | "steady" | "focus";
  strengths: string[];
  priorities: string[];
  breakdown: Record<string, number>;
}

// Shown for the demo profile until the first live result: no number (chance null)
// so the score never flickers from a canned value to the real one.
const DEMO_SAMPLE_PREDICTION: PredictionView = {
  chance: null,
  label: DEMO_SAMPLE_LOADING_LABEL,
  tone: "steady",
  strengths: [
    "Clears Standard Campus Cutoffs (CGPA 8.1/10 for Tier-2 & most product drives)",
    "Clean Backlog Status (0 Active Backlogs)",
    "Baseline Industry Exposure (1 internship recorded)",
  ],
  priorities: [
    "CGPA 8.1 is borderline for strict 8.0+ Dream/Tier-1 shortlists — offset this with verified GitHub repos and DSA proof.",
    "Deepen production impact from your internship with measurable latency/scale metrics in STAR & ATS bullets.",
    "Unverified High Coding Claim (8.0/10): Link a live LeetCode/CodeChef profile and prove problem volume under timed conditions.",
    "Missing GitHub Profile Link — Senior Hiring Managers audit live commits, tests, and README quality before interviews.",
    "Upload and audit your PDF resume in Slide 02 (JD & Resume Lab — ATS Resume Studio) to verify keyword coverage & project rigor.",
  ],
  breakdown: {},
};

// Last live /api/predict result for this browser session, keyed by profile email,
// so remounts and failed refetches show the real last value instead of a placeholder.
const LIVE_PREDICTION_KEY = "pathfinder_last_live_prediction";

function readCachedLivePrediction(email: string | undefined): PredictionView | null {
  try {
    const raw = window.sessionStorage.getItem(LIVE_PREDICTION_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const rec = data as { email?: unknown; prediction?: unknown };
    if (rec.email !== (email || "").toLowerCase()) return null;
    const pred = rec.prediction as Partial<PredictionView> | undefined;
    if (!pred || typeof pred.chance !== "number") return null;
    return {
      chance: pred.chance,
      label: typeof pred.label === "string" ? pred.label : "",
      tone: pred.tone === "strong" || pred.tone === "steady" || pred.tone === "focus" ? pred.tone : "focus",
      strengths: Array.isArray(pred.strengths) ? pred.strengths : [],
      priorities: Array.isArray(pred.priorities) ? pred.priorities : [],
      breakdown: pred.breakdown && typeof pred.breakdown === "object" ? pred.breakdown : {},
    };
  } catch {
    return null;
  }
}

function writeCachedLivePrediction(email: string | undefined, prediction: PredictionView): void {
  try {
    window.sessionStorage.setItem(
      LIVE_PREDICTION_KEY,
      JSON.stringify({ email: (email || "").toLowerCase(), prediction })
    );
  } catch {
    // Storage unavailable: caching is best-effort.
  }
}


// Remembers that the saved profile started as the demo sample, so the banner
// survives a reload even after the student edits a few sample fields.
const DEMO_FLAG_KEY = "pathfinder_profile_is_sample";

// Guest-mode edits live under their own key that logout does not clear, so
// re-entering guest mode restores them instead of resetting to the sample.
const GUEST_EMAIL = "guest@pathfinder.ai";
const GUEST_DRAFT_KEY = "pathfinder_guest_profile_draft";

function readGuestDraft(): { profile: Record<string, unknown>; isDemo: boolean } | null {
  try {
    const raw = localStorage.getItem(GUEST_DRAFT_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const rec = data as { profile?: unknown; isDemo?: unknown };
    if (typeof rec.profile !== "object" || rec.profile === null) return null;
    const draft = rec.profile as Record<string, unknown>;
    if (!draft.branch) return null;
    return { profile: draft, isDemo: rec.isDemo === true };
  } catch {
    return null;
  }
}

function isDemoSampleProfile(p: StudentProfileState | null | undefined): boolean {
  if (!p) return false;
  return (
    (p.email || "").toLowerCase() === "guest@pathfinder.ai" &&
    !isProfileUnconfigured(p) &&
    Number(p.cgpa) === DEMO_GUEST_PROFILE.cgpa &&
    p.branch === DEMO_GUEST_PROFILE.branch &&
    Number(p.backlogs) === DEMO_GUEST_PROFILE.backlogs &&
    Number(p.internships) === DEMO_GUEST_PROFILE.internships &&
    Number(p.coding) === DEMO_GUEST_PROFILE.coding &&
    Number(p.communication) === DEMO_GUEST_PROFILE.communication
  );
}

export default function Home({ initialTab, initialAuthView }: HomeProps = {}) {
  const [presenterState, setPresenterState] = useState<PresenterState>(() => presenterEngine.getState());
  useEffect(() => presenterEngine.subscribe(setPresenterState), []);

  const [activeTab, setActiveTab] = useState<TabId>(() => {
    if (initialTab) return initialTab;
    if (typeof window !== "undefined") {
      const pathname = window.location.pathname.toLowerCase();
      if (pathname.includes("blueprint")) return "projects";
      if (pathname.includes("resume")) return "resume";
      if (pathname.includes("interview")) return "interview";
      const params = new URLSearchParams(window.location.search);
      const t = params.get("tab");
      if (
        t &&
        [
          "overview",
          "interview",
          "skills",
          "projects",
          "analytics",
          "resume",
          "branches",
          "progress",
          "profile",
          "roles",
        ].includes(t)
      ) {
        return t as TabId;
      }
      if (t === "defense" || t === "viva" || t === "mock-interview") return "interview";
      if (t === "missions") return "skills";
      if (t === "action") return "overview";
    }
    return "overview";
  });

  const [focusOnDas, setFocusOnDas] = useState(false);
  const [dasLayoutMode, setDasLayoutMode] = useState<DasLayoutMode>(() => {
    if (typeof window !== "undefined") {
      try {
        const param = new URLSearchParams(window.location.search).get("dasLayout");
        if (param === "docked" || param === "background") return param;
      } catch { }
    }
    return DAS_LAYOUT;
  });
  const [isDasSpeaking, setIsDasSpeaking] = useState(false);
  const [isStageDockedOpen, setIsStageDockedOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return DAS_LAYOUT === "docked";
    try {
      const param = new URLSearchParams(window.location.search).get("dasLayout");
      const mode = param === "docked" || param === "background" ? param : DAS_LAYOUT;
      return mode === "docked" && window.innerWidth >= 1280;
    } catch {
      return DAS_LAYOUT === "docked" && window.innerWidth >= 1280;
    }
  });
  const { getScreenPayload } = useScreenWatcher(activeTab);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [activeTab]);

  useEffect(() => {
    if (initialTab && initialTab !== activeTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Central DAS + Gemini Live Agent Automation Listeners
  useEffect(() => {
    const mapToValidTab = (rawTab: string, fallbackTab?: string): { tab: TabId; scrollId?: string } => {
      const normalized = rawTab.toLowerCase().trim();
      const tabMap: Record<string, { tab: TabId; scrollId?: string }> = {
        overview: { tab: "overview" },
        dashboard: { tab: "overview" },
        home: { tab: "overview" },
        interview: { tab: "interview" },
        "mock-interview": { tab: "interview" },
        mock_interview: { tab: "interview" },
        action: { tab: "overview", scrollId: "career-action-center" },
        "action-center": { tab: "overview", scrollId: "career-action-center" },
        action_center: { tab: "overview", scrollId: "career-action-center" },
        "ai-action": { tab: "overview", scrollId: "career-action-center" },
        missions: { tab: "analytics", scrollId: "sprint-roadmap" },
        roles: { tab: "roles" },
        "role-intelligence": { tab: "roles" },
        "company-radar": { tab: "overview", scrollId: "career-company-radar" },
        "what-if": { tab: "projects" },
        whatif: { tab: "projects" },
        "github-proof": { tab: "projects" },
        skills: { tab: "skills" },
        roadmap: { tab: "analytics", scrollId: "sprint-roadmap" },
        projects: { tab: "projects" },
        blueprints: { tab: "projects" },
        analytics: { tab: "analytics" },
        cohort: { tab: "analytics", scrollId: "cohort-explorer" },
        resume: { tab: "resume" },
        "jd-tailor": { tab: "resume" },
        jd: { tab: "resume" },
        "coding-arena": { tab: "interview" },
        "live-coding": { tab: "interview" },
        branches: { tab: "branches" },
        defense: { tab: "interview" },
        viva: { tab: "interview" },
        "project-defense": { tab: "interview" },
        profile: { tab: "profile" },
        progress: { tab: "progress" },
        "my-progress": { tab: "progress" },
        my_progress: { tab: "progress" },
        journey: { tab: "progress" },
        "progress-journey": { tab: "progress" },
        "skill-gap": { tab: "overview", scrollId: "career-skill-gap" },
      };
      const fallback = String(fallbackTab || "").toLowerCase().trim();
      return tabMap[normalized] || tabMap[fallback] || { tab: "overview" };
    };

    const scrollToElement = (target?: string) => {
      if (!target) return;
      setTimeout(() => {
        const el =
          document.getElementById(target) ||
          document.querySelector(`[data-das-id="${target}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 250);
    };

    let tourTimers: number[] = [];
    let lastTourSignature = "";
    let lastTourStartedAt = 0;

    const cancelGuidedTour = () => {
      if (tourTimers.length > 0) {
        tourTimers.forEach((id) => window.clearTimeout(id));
        tourTimers = [];
      }
      lastTourSignature = "";
      presenterEngine.stop();
      toast.dismiss("das-tour-toast");
    };

    const handlePresenterSubtab = (ev: Event) => {
      const ws = (ev as CustomEvent)?.detail?.workspace;
      if (ws === "coding" || ws === "mock") {
        setInterviewWorkspace(ws);
      }
    };

    const handleDASNavigate = (e: any) => {
      if (e.detail && e.detail.tab) {
        if (!e.detail.fromPresenter) {
          cancelGuidedTour();
        }
        const rawNormalized = String(e.detail.tab).toLowerCase().trim();
        if (rawNormalized === "defense" || rawNormalized === "viva" || rawNormalized === "project-defense") {
          setInterviewMode("defense");
          setInterviewWorkspace("mock");
        } else if (rawNormalized === "mock-interview" || rawNormalized === "mock_interview") {
          setInterviewMode("company");
          setInterviewWorkspace("mock");
        } else if (rawNormalized === "interview" || rawNormalized === "coding-arena" || rawNormalized === "live-coding") {
          setInterviewWorkspace("coding");
        }
        const mapped = mapToValidTab(e.detail.tab);
        setActiveTab(mapped.tab);
        setFocusOnDas(false);
        if (e.detail.fromPresenter) {
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          scrollToElement(e.detail.scrollTarget || e.detail.targetId || mapped.scrollId);
        }
      }
    };

    const handleDASResume = () => setShowOnePageResume(true);

    const handleDASInterview = (e: any) => {
      if (e.detail) {
        handleLaunchMockInterview(
          e.detail.company || "Razorpay / Fintech",
          e.detail.role || "Full Stack Engineer"
        );
      } else {
        setActiveTab("interview");
      }
    };

    const handleDASSetFilter = (e: any) => {
      if (e.detail && e.detail.filter) {
        setActiveTab("projects");
        setFocusOnDas(false);
        window.dispatchEvent(
          new CustomEvent("das-filter-projects", { detail: { branch: e.detail.filter } })
        );
      }
    };

    const handleDASUpdateProfile = (e: any) => {
      const field = e?.detail?.field;
      const value = e?.detail?.value;
      if (!field || value === undefined) return;
      let displayVal: string | number = String(value);
      setProfile((prev) => {
        const next = { ...prev } as any;
        const fKey = String(field).trim();
        if (fKey === "cgpa") {
          const clamped = Math.max(0, Math.min(10, Number(value)));
          if (Number.isNaN(clamped)) return prev;
          next.cgpa = Number(clamped.toFixed(2));
          displayVal = next.cgpa;
        } else if (fKey === "backlogs") {
          const clamped = Math.max(0, Math.round(Number(value)));
          if (Number.isNaN(clamped)) return prev;
          next.backlogs = clamped;
          displayVal = clamped;
        } else if (fKey === "coding" || fKey === "communication") {
          const clamped = Math.max(1, Math.min(10, Math.round(Number(value))));
          if (Number.isNaN(clamped)) return prev;
          next[fKey] = clamped;
          displayVal = clamped;
        } else if (fKey === "internships") {
          const clamped = Math.max(0, Math.round(Number(value)));
          if (Number.isNaN(clamped)) return prev;
          next.internships = clamped;
          displayVal = clamped;
        } else if (fKey === "branch") {
          next.branch = String(value).toUpperCase();
          displayVal = next.branch;
        } else if (fKey === "targetRole" || fKey === "target_role") {
          next.targetRole = String(value);
          displayVal = next.targetRole;
        } else if (fKey === "fullName" || fKey === "full_name") {
          next.fullName = String(value).trim();
          displayVal = next.fullName;
          setUsername(next.fullName);
        } else {
          return prev;
        }
        try {
          localStorage.setItem("pathfinder_profile_draft", JSON.stringify(next));
        } catch { }
        queueMicrotask(() => {
          void fetchPrediction(next);
          if (!e?.detail?.silentToast) {
            toast.success(`Updated ${String(field).toUpperCase()} to ${displayVal}`, {
              id: "das-profile-update",
            });
          }
        });
        return next;
      });
    };

    const handleDASDemoProfile = (e: any) => {
      const act = String(e?.detail?.action || "load").toLowerCase();
      if (act === "clear") {
        handleClearDemoProfile();
      } else {
        handleLoadDemoProfile();
      }
    };

    let lastNavToastTab = "";
    let lastNavToastAt = 0;

    // Handler for toolRunner.ts (pathfinder:agent-action)
    const handleAgentAction = (event: Event) => {
      const customEvent = event as CustomEvent;
      const { toolName, args } = customEvent.detail || {};

      // 1. Automatic Tab Switching
      if (toolName === "navigate_dashboard_tab" && args?.tabName) {
        cancelGuidedTour();
        const rawNormalized = String(args.tabName).toLowerCase().trim();
        if (rawNormalized === "defense" || rawNormalized === "viva" || rawNormalized === "project-defense") {
          setInterviewMode("defense");
          setInterviewWorkspace("mock");
        } else if (rawNormalized === "mock-interview" || rawNormalized === "mock_interview") {
          setInterviewMode("company");
          setInterviewWorkspace("mock");
        } else if (rawNormalized === "interview" || rawNormalized === "coding-arena" || rawNormalized === "live-coding") {
          setInterviewWorkspace("coding");
        }
        const mapped = mapToValidTab(String(args.tabName), args.canonicalTab);
        setActiveTab(mapped.tab);
        setFocusOnDas(false);
        scrollToElement(mapped.scrollId);
        const now = Date.now();
        if (lastNavToastTab !== mapped.tab || now - lastNavToastAt > 2500) {
          lastNavToastTab = mapped.tab;
          lastNavToastAt = now;
          const toastLabels: Record<string, string> = {
            overview: "01 Overview",
            resume: "02 JD & Resume Lab",
            interview: "03 Coding & Viva Arena",
            projects: "04 What-If & GitHub Proof",
            analytics: "05 Dataset & Roadmap",
            progress: "06 My Progress",
            profile: "Profile & Settings",
          };
          toast.info(`Switched to ${toastLabels[mapped.tab] || mapped.tab.toUpperCase()}`, { id: "das-nav-toast" });
        }
      }

      // 2. Automatic Slide 04 What-If & GitHub Proof Open
      if (toolName === "open_blueprint" && args?.blueprintNumber) {
        cancelGuidedTour();
        setActiveTab("projects");
        setFocusOnDas(false);
        toast.success(`Opening Slide 04 What-If & GitHub Proof`);
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent("das-open-blueprint", {
              detail: { blueprintNumber: Number(args.blueprintNumber) },
            })
          );
        }, 300);
      }

      // 3. Live Readiness Score Update during Viva / Mock Interview
      if (toolName === "update_readiness_score" && typeof args?.scoreDelta === "number") {
        const delta = Number(args.scoreDelta);
        setPrediction((prev) => {
          const baseChance = prev.chance ?? 50;
          const nextChance = Math.min(99, Math.max(10, Number((baseChance + delta).toFixed(1))));
          return {
            ...prev,
            chance: nextChance,
            tone: nextChance >= 75 ? "strong" : nextChance >= 55 ? "steady" : "focus",
          };
        });
        if (delta >= 0) {
          toast.success(`Readiness Score +${delta}%: ${args.feedback || "Strong answer!"}`);
        } else {
          toast.warning(
            `Readiness Score ${delta}%: ${args.feedback || "Needs deeper architecture clarity."}`
          );
        }
      }

      // 4. Placement Intelligence Lookup Notification
      if (toolName === "fetch_placement_intelligence_for_client") {
        toast.info(
          `Analyzing 972-record synthetic placement dataset for: ${args?.companyOrBranch || "Placement Analytics"}...`
        );
      }
    };

    const ALL_TOUR_SLIDES: Record<string, { id: TabId; label: string }> = {
      overview: { id: "overview", label: "01 Overview" },
      resume: { id: "resume", label: "02 JD & Resume Lab" },
      interview: { id: "interview", label: "03 Coding & Viva Arena" },
      projects: { id: "projects", label: "04 What-If & GitHub Proof" },
      analytics: { id: "analytics", label: "05 Dataset & Roadmap" },
      progress: { id: "progress", label: "06 My Progress" },
      profile: { id: "profile", label: "Profile & Settings" },
    };
    const DEFAULT_TOUR_ORDER: TabId[] = [
      "overview",
      "resume",
      "interview",
      "projects",
      "analytics",
      "progress",
    ];

    const handleGuidedTour = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail || {};
      const requestedRaw = Array.isArray(detail.slides) ? detail.slides : [];
      const resolvedIds: TabId[] = [];
      for (const rawItem of requestedRaw) {
        const mapped = mapToValidTab(String(rawItem || "")).tab;
        if (ALL_TOUR_SLIDES[mapped] && !resolvedIds.includes(mapped)) {
          resolvedIds.push(mapped);
        }
      }
      const targetIds = resolvedIds.length > 0 ? resolvedIds : DEFAULT_TOUR_ORDER;
      const intervalMs = Math.max(3500, Math.min(12000, Number(detail.intervalMs) || 6500));
      const sig = targetIds.join(",");
      const now = Date.now();
      if (sig === lastTourSignature && now - lastTourStartedAt < 2200) {
        return;
      }

      cancelGuidedTour();
      lastTourSignature = sig;
      lastTourStartedAt = now;
      setFocusOnDas(false);
      // Live PPT Presenter Mode: starts on Slide 1 and advances/spotlights IN SYNC as DAS speaks
      presenterEngine.startPresentation(targetIds, Math.max(7000, intervalMs));
    };

    window.addEventListener("das-guided-tour", handleGuidedTour);
    window.addEventListener("das-cancel-tour", cancelGuidedTour);
    window.addEventListener("das-presenter-subtab", handlePresenterSubtab);
    window.addEventListener("das-navigate", handleDASNavigate);
    window.addEventListener("das-navigate-tab", handleDASNavigate);
    window.addEventListener("das-open-resume-builder", handleDASResume);
    window.addEventListener("das-open-mock-interview", handleDASInterview);
    window.addEventListener("das-set-filter", handleDASSetFilter);
    window.addEventListener("das-update-profile", handleDASUpdateProfile);
    window.addEventListener("das-demo-profile", handleDASDemoProfile);
    window.addEventListener("pathfinder:agent-action", handleAgentAction);

    return () => {
      cancelGuidedTour();
      window.removeEventListener("das-guided-tour", handleGuidedTour);
      window.removeEventListener("das-cancel-tour", cancelGuidedTour);
      window.removeEventListener("das-presenter-subtab", handlePresenterSubtab);
      window.removeEventListener("das-navigate", handleDASNavigate);
      window.removeEventListener("das-navigate-tab", handleDASNavigate);
      window.removeEventListener("das-open-resume-builder", handleDASResume);
      window.removeEventListener("das-open-mock-interview", handleDASInterview);
      window.removeEventListener("das-set-filter", handleDASSetFilter);
      window.removeEventListener("das-update-profile", handleDASUpdateProfile);
      window.removeEventListener("das-demo-profile", handleDASDemoProfile);
      window.removeEventListener("pathfinder:agent-action", handleAgentAction);
    };
  }, []);

  // Listen to voice/automation Focus-on-DAS & Docked Stage layout events
  useEffect(() => {
    const onToggleFocus = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (typeof detail?.focus === "boolean") {
        setFocusOnDas(detail.focus);
      } else {
        setFocusOnDas((prev) => !prev);
      }
    };
    const onStageLayout = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (typeof detail?.dockedOpen === "boolean") {
        setIsStageDockedOpen(detail.dockedOpen);
      }
      if (typeof detail?.focusMode === "boolean") {
        setFocusOnDas(detail.focusMode);
      }
      if (typeof detail?.isSpeaking === "boolean") {
        setIsDasSpeaking(detail.isSpeaking);
      }
      if (detail?.layoutMode === "background" || detail?.layoutMode === "docked") {
        setDasLayoutMode(detail.layoutMode);
      }
    };
    window.addEventListener("das-toggle-focus", onToggleFocus);
    window.addEventListener("das-stage-layout", onStageLayout);
    return () => {
      window.removeEventListener("das-toggle-focus", onToggleFocus);
      window.removeEventListener("das-stage-layout", onStageLayout);
    };
  }, []);

  const [profile, setProfile] = useState<StudentProfileState>(() => {
    if (typeof window !== "undefined") {
      return buildInitialProfileFromStorage(
        localStorage.getItem("pathfinder_profile_draft"),
        localStorage.getItem("pathfinder_user")
      );
    }
    return DEFAULT_STUDENT_PROFILE;
  });
  const profileRef = useRef<StudentProfileState>(profile);
  profileRef.current = profile;

  const [isDemoProfile, setIsDemoProfile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      const flag = localStorage.getItem(DEMO_FLAG_KEY);
      if (flag === "1" || flag === "0") return flag === "1";
      const saved = localStorage.getItem("pathfinder_profile_draft");
      if (saved) {
        return isDemoSampleProfile(JSON.parse(saved));
      }
      const userRaw = localStorage.getItem("pathfinder_user");
      if (!userRaw) return true;
      const userParsed = JSON.parse(userRaw);
      return (userParsed?.email || "").toLowerCase() === "guest@pathfinder.ai";
    } catch {
      return true;
    }
  });


  // Logged-in flows set the demo state through this, so the marker is written
  // even when the state value does not change. Logout only clears it.
  const setDemoProfile = useCallback((value: boolean) => {
    setIsDemoProfile(value);
    try {
      localStorage.setItem(DEMO_FLAG_KEY, value ? "1" : "0");
    } catch {
      // Storage can be blocked (private mode); the banner then follows the profile only.
    }
  }, []);

  const [showOnePageResume, setShowOnePageResume] = useState<boolean>(false);
  const [arenaCustomChallenge, setArenaCustomChallenge] = useState<{
    company: string;
    role: string;
    question: string;
    starterCode: string;
    expectedKeywords: string[];
  } | null>(null);
  const [interviewCompany, setInterviewCompany] = useState<string>("Razorpay / Fintech");
  const [interviewRole, setInterviewRole] = useState<string>("Full Stack Engineer");
  const [interviewMode, setInterviewMode] = useState<"company" | "defense">(() => {
    if (typeof window !== "undefined") {
      const t = new URLSearchParams(window.location.search).get("tab")?.toLowerCase();
      if (t === "defense" || t === "viva") return "defense";
    }
    return "company";
  });
  const [interviewWorkspace, setInterviewWorkspace] = useState<"coding" | "mock">(() => {
    if (typeof window !== "undefined") {
      const t = new URLSearchParams(window.location.search).get("tab")?.toLowerCase();
      if (t === "defense" || t === "viva" || t === "mock-interview") return "mock";
      if (window.location.pathname.startsWith("/mock-interview")) return "mock";
    }
    return "coding";
  });

  const handleLaunchMockInterview = (companyName: string, roleTitle: string) => {
    setInterviewMode("company");
    setInterviewWorkspace("mock");
    setInterviewCompany(companyName);
    setInterviewRole(roleTitle);
    setActiveTab("interview");
  };

  // Authentication State
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("logout") === "1") {
      localStorage.removeItem("pathfinder_user");
      return false;
    }
    if (params.get("demo") === "1") {
      return true;
    }
    return Boolean(localStorage.getItem("pathfinder_user"));
  });

  // Mirror guest-mode edits into the guest draft key (kept across logout).
  useEffect(() => {
    if (!isAuthenticated || (profile.email || "").toLowerCase() !== GUEST_EMAIL) return;
    try {
      localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify({ profile, isDemo: isDemoProfile }));
    } catch {
      // Storage can be blocked (private mode); guest edits then last for this session only.
    }
  }, [isAuthenticated, profile, isDemoProfile]);

  // Identity state: checks localStorage, URL, or parent session
  const [username, setUsername] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("pathfinder_user");
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed.username) return parsed.username;
        } catch { }
      }
    }
    return "Student";
  });

  const [email, setEmail] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("pathfinder_user");
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed.email) return parsed.email;
        } catch { }
      }
    }
    return "";
  });

  const [userRole, setUserRole] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("pathfinder_user");
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed.role) return parsed.role;
        } catch { }
      }
    }
    return "student";
  });

  const [isServerWakingUp, setIsServerWakingUp] = useState<boolean>(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [oauthSigningIn, setOauthSigningIn] = useState<boolean>(false);
  const [authView, setAuthView] = useState<"landing" | "login">(() => {
    if (initialAuthView) return initialAuthView;
    if (typeof window === "undefined") return "landing";
    const pathname = window.location.pathname.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash || "";
    if (
      pathname === "/login" ||
      pathname === "/signin" ||
      params.get("auth") === "login" ||
      params.get("oauth_error") ||
      hash.includes("oauth_error=")
    ) {
      return "login";
    }
    return "landing";
  });
  const oauthHandledRef = useRef<boolean>(false);
  const loginSeqRef = useRef<number>(0);
  const pendingAuthSyncRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (initialAuthView) {
      setAuthView(initialAuthView);
    }
  }, [initialAuthView]);

  useEffect(() => {
    if (oauthError && !isAuthenticated) {
      setAuthView("login");
    }
  }, [oauthError, isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated || typeof window === "undefined") return;
    const handlePopState = () => {
      const pathname = window.location.pathname.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      if (pathname === "/login" || pathname === "/signin" || params.get("auth") === "login") {
        setAuthView("login");
      } else {
        setAuthView("landing");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isAuthenticated]);

  const openLoginView = () => {
    setAuthView("login");
    if (typeof window !== "undefined") {
      try {
        const pathname = window.location.pathname.toLowerCase();
        if (pathname !== "/login" && pathname !== "/signin") {
          window.history.pushState({ authView: "login" }, "", "/login");
        }
      } catch { }
    }
  };

  const openLandingView = () => {
    setAuthView("landing");
    if (typeof window !== "undefined") {
      try {
        if (window.location.pathname !== "/" || window.location.search) {
          window.history.pushState({ authView: "landing" }, "", "/");
        }
      } catch { }
    }
  };

  // Dynamic Document Page Titles & ?tab= URL sync based on Auth & Active Tab
  useEffect(() => {
    if (!isAuthenticated) {
      document.title =
        authView === "login"
          ? "Sign In · Pathfinder 2.0"
          : "Pathfinder 2.0 · Autonomous AI Career Intelligence";
      return;
    }
    const titles: Record<TabId, string> = {
      overview: "Executive Dashboard · Pathfinder 2.0",
      interview: "Interview & Project Defense Simulator · Pathfinder 2.0",
      skills: "6-Week Sprint Roadmap · Pathfinder 2.0",
      projects: "What-If ML Simulator & GitHub Proof · Pathfinder 2.0",
      analytics: "Cohort Placement Intelligence · Pathfinder 2.0",
      resume: "ATS Resume Studio & Scanner · Pathfinder 2.0",
      branches: "Branch & Degree Analytics · Pathfinder 2.0",
      profile: "Candidate Profile & SSOT · Pathfinder 2.0",
      progress: "My Progress Journey · Pathfinder 2.0",
      roles: "Target Role Intelligence · Pathfinder 2.0",
    };
    document.title = titles[activeTab] || "Pathfinder 2.0 · Autonomous AI Career Intelligence";
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        // The interview tab writes its open workspace, so a reload reopens it.
        let urlTab: string = activeTab;
        if (activeTab === "interview" && interviewWorkspace === "mock") {
          urlTab = interviewMode === "defense" ? "defense" : "mock-interview";
        }
        if (url.searchParams.get("tab") !== urlTab) {
          url.searchParams.set("tab", urlTab);
          window.history.replaceState({}, "", `${url.pathname}?${url.searchParams.toString()}`);
        }
      } catch { }
    }
  }, [activeTab, isAuthenticated, authView, interviewWorkspace, interviewMode]);


  // Authentication session expiration listener (401 token revocation)
  useEffect(() => {
    const handleRemoteLogout = () => {
      loginSeqRef.current++;
      setIsAnalyzingResume(false);
      pendingAuthSyncRef.current = null;
      localStorage.removeItem("pathfinder_user");
      clearToken();
      localStorage.removeItem("pathfinder_profile");
      localStorage.removeItem("pathfinder_profile_draft");
      localStorage.removeItem(DEMO_FLAG_KEY);
      localStorage.removeItem("pathfinder_onboarding_draft");
      localStorage.removeItem("pathfinder_backend_profile");
      localStorage.removeItem("pathfinder_session_email");
      localStorage.removeItem("userEmail");
      localStorage.removeItem("userName");
      localStorage.removeItem("userRole");
      localStorage.removeItem("isOwner");
      localStorage.removeItem("das_mode");
      localStorage.removeItem("das_honorific_override");
      clearRememberedGuestName();
      setIsAuthenticated(false);
      setAuthView("landing");
      setUserRole("student");
    };
    window.addEventListener("pathfinder_logout", handleRemoteLogout);
    return () => window.removeEventListener("pathfinder_logout", handleRemoteLogout);
  }, []);

  // Auto-detect and force Boss mode on app load without waiting for login
  useEffect(() => {
    initAuthMode();
  }, []);

  // Complete OAuth returns before rendering either the login card or dashboard.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (oauthHandledRef.current) return;

    const searchParams = new URLSearchParams(window.location.search);
    const oauthCode = searchParams.get("oauth_code");
    const queryError = searchParams.get("oauth_error");
    if (oauthCode || queryError) {
      oauthHandledRef.current = true;
      window.history.replaceState(null, "", window.location.pathname);

      if (queryError) {
        const messages: Record<string, string> = {
          google_not_configured: "Google sign-in is not configured yet.",
          github_not_configured: "GitHub sign-in is not configured yet.",
          google_cancelled: "Google sign-in was cancelled.",
          github_cancelled: "GitHub sign-in was cancelled.",
          google_failed: "Google sign-in failed, please try again.",
          github_failed: "GitHub sign-in failed, please try again.",
          google_timeout: "Google took too long to respond. Please try again.",
          github_timeout: "GitHub took too long to respond. Please try again.",
          state_invalid: "Your sign-in session expired. Please try again.",
        };
        setOauthError(
          messages[queryError.toLowerCase()] || "Sign-in was cancelled or failed. Please try again."
        );
        return;
      }

      if (oauthCode) {
        setOauthSigningIn(true);
        void (async () => {
          try {
            const exchange = () =>
              fetchWithTimeout(
                `${API_BASE}/api/auth/oauth/exchange`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ code: oauthCode }),
                },
                60000
              );

            let exchangeResp: Response;
            try {
              exchangeResp = await exchange();
            } catch (networkErr) {
              if (networkErr instanceof TypeError) {
                await new Promise((resolve) => setTimeout(resolve, 1500));
                exchangeResp = await exchange();
              } else {
                throw networkErr;
              }
            }

            const authData = await exchangeResp.json().catch(() => ({} as any));
            if (!exchangeResp.ok || !authData.success || !authData.user || !authData.token) {
              throw new Error(
                authData.message || authData.detail || "OAuth sign-in could not be completed."
              );
            }

            let priorIsOwner = false;
            try {
              const prevUser = JSON.parse(localStorage.getItem("pathfinder_user") || "{}");
              if (
                prevUser?.email &&
                String(prevUser.email).toLowerCase() ===
                  String(authData.user.email || "").toLowerCase()
              ) {
                priorIsOwner = Boolean(prevUser.is_owner);
              }
            } catch { }
            const resolvedIsOwner =
              typeof authData.user?.is_owner === "boolean"
                ? authData.user.is_owner
                : priorIsOwner;

            setToken(authData.token);
            localStorage.setItem(
              "pathfinder_user",
              JSON.stringify({ ...authData.user, is_owner: resolvedIsOwner })
            );
            setServerIsOwner(resolvedIsOwner);
            setUserRole(authData.user.role || "student");
            setOauthError(null);
            await handleLogin({
              username: authData.user.username || "Student",
              email: authData.user.email,
              is_owner: resolvedIsOwner,
            });
          } catch (error) {
            const isAbort = error instanceof DOMException && error.name === "AbortError";
            setOauthError(
              isAbort
                ? "Sign-in timed out. Please try again."
                : error instanceof TypeError
                  ? "Network error while signing in. Please try again."
                  : error instanceof Error
                    ? error.message
                    : "OAuth sign-in could not be completed."
            );
          } finally {
            setOauthSigningIn(false);
          }
        })();
      }
      return;
    }

    const hash = window.location.hash;
    if (!hash || (!hash.includes("oauth_token=") && !hash.includes("oauth_error="))) {
      return;
    }

    const fragmentStr = hash.startsWith("#") ? hash.slice(1) : hash;
    const params = new URLSearchParams(fragmentStr);

    const token = params.get("oauth_token");
    const error = params.get("oauth_error");

    window.history.replaceState(null, "", window.location.pathname + window.location.search);

    if (error) {
      setOauthError(decodeURIComponent(error.replace(/\+/g, " ")));
      return;
    }

    if (token) {
      if (!/^[A-Za-z0-9._-]{10,2048}$/.test(token)) {
        setOauthError("Invalid OAuth session token format. Please sign in again.");
        return;
      }
      void (async () => {
        try {
          const meResp = await fetchWithTimeout(
            `${API_BASE}/api/auth/me`,
            {
              headers: { Authorization: `Bearer ${token}` },
            },
            6000
          );
          if (meResp.ok) {
            const userData = await meResp.json();
            if (userData && userData.email) {
              const verifiedToken =
                typeof userData.token === "string" && userData.token.trim()
                  ? userData.token.trim()
                  : "";
              if (verifiedToken) {
                setToken(verifiedToken);
              }
              let priorIsOwner = false;
              try {
                const prevUser = JSON.parse(localStorage.getItem("pathfinder_user") || "{}");
                if (
                  prevUser?.email &&
                  String(prevUser.email).toLowerCase() ===
                    String(userData.email || "").toLowerCase()
                ) {
                  priorIsOwner = Boolean(prevUser.is_owner);
                }
              } catch { }
              const resolvedIsOwner =
                typeof userData?.is_owner === "boolean"
                  ? userData.is_owner
                  : priorIsOwner;

              localStorage.setItem(
                "pathfinder_user",
                JSON.stringify({ ...userData, is_owner: resolvedIsOwner })
              );
              setServerIsOwner(resolvedIsOwner);
              setUserRole(userData.role || "student");
              await handleLogin({
                username: userData.username || "Student",
                email: userData.email,
                is_owner: resolvedIsOwner,
              });
            }
          } else {
            setOauthError("Failed to verify OAuth session. Please try signing in again.");
          }
        } catch {
          setOauthError("Network error while completing OAuth authentication.");
        }
      })();
    }
  }, []);

  // 1. Prediction State
  const UNCONFIGURED_PREDICTION: {
    chance: number | null;
    label: string;
    tone: "strong" | "steady" | "focus";
    strengths: string[];
    priorities: string[];
    breakdown: Record<string, number>;
  } = {
    chance: null,
    label: "Awaiting Profile Input",
    tone: "focus",
    strengths: [],
    priorities: [
      "Open Profile & Settings in the top-right menu to enter your CGPA, branch, and skills to compute placement readiness.",
    ],
    breakdown: {},
  };

  const [prediction, setPrediction] = useState<PredictionView>(() => {
    if (isProfileUnconfigured(profile)) return UNCONFIGURED_PREDICTION;
    const cachedLive = readCachedLivePrediction(profile.email);
    if (cachedLive) return cachedLive;
    if (isDemoSampleProfile(profile)) return DEMO_SAMPLE_PREDICTION;
    return {
      chance: null,
      label: PREDICTION_PENDING_LABEL,
      tone: "focus",
      strengths: [],
      priorities: [
        "Fetching your hybrid Random Forest + evidence rubric score from the Pathfinder backend...",
      ],
      breakdown: {},
    };
  });
  const [isCalculating, setIsCalculating] = useState(false);
  const predictionRetryRef = useRef<number>(0);
  const predictionReqSeqRef = useRef<number>(0);
  const predictionRetryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (predictionRetryTimerRef.current !== null) {
        window.clearTimeout(predictionRetryTimerRef.current);
        predictionRetryTimerRef.current = null;
      }
    };
  }, []);

  // Continuously broadcast live login-to-logout activity, active slide & profile telemetry to DAS (MERGING — never wiping compiler/click state!)
  useEffect(() => {
    const knowledge = getTabKnowledge(activeTab);
    if (isAuthenticated) {
      startSessionMonitor({
        userEmail: email,
        userName: username,
        role: getUserRole(),
      });
      recordSlideVisit(activeTab, knowledge?.title);
    }

    const publishContext = () => {
      const prev =
        typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__
          ? (window as any).__DAS_PAGE_CONTEXT__
          : {};
      const act = getActivitySnapshot();
      const liveContext = {
        ...prev,
        activeTab,
        tabTitle: knowledge?.title || activeTab,
        purpose: knowledge?.purpose || "",
        howToExplain: knowledge?.howToUse || "",
        widgetsShown: knowledge?.widgets || [],
        focusOnDas,
        isAuthenticated,
        honorific: getUserRole(),
        userName: username,
        userEmail: email,
        readinessChance: prediction.chance,
        tone: prediction.tone,
        strengths: (prediction.strengths || []).slice(0, 4),
        priorities: (prediction.priorities || []).slice(0, 4),
        branch: profile.branch,
        cgpa: profile.cgpa,
        backlogs: profile.backlogs,
        internships: profile.internships,
        coding: profile.coding,
        communication: profile.communication,
        projectsCount: profile.projectsCount,
        certificationsCount: (profile.certifications || []).length,
        githubVerifiedScore: profile.githubVerifiedScore ?? null,
        targetRole: profile.targetRole,
        skillsSample: (profile.technicalSkills || []).slice(0, 10),
        sessionMinutes: act.sessionMinutes,
        visitedSlides: act.visitedSlides,
        recentActions: act.recentActions,
        bestAts: act.bestAts,
        arenaAvg: act.arenaAvg,
        arenaCount: act.arenaCount,
        interviewAvg: act.interviewAvg,
        interviewCount: act.interviewCount,
        roadmapWeeksDone: act.roadmapWeeksDone,
        timestamp: Date.now(),
      };
      (window as any).__DAS_PAGE_CONTEXT__ = liveContext;
      window.dispatchEvent(new CustomEvent("das:page-context", { detail: liveContext }));
    };

    publishContext();
    window.addEventListener(PROGRESS_UPDATED_EVENT, publishContext);
    return () => {
      window.removeEventListener(PROGRESS_UPDATED_EVENT, publishContext);
    };
  }, [
    activeTab,
    focusOnDas,
    isAuthenticated,
    username,
    email,
    prediction.chance,
    prediction.tone,
    prediction.strengths,
    prediction.priorities,
    profile.branch,
    profile.cgpa,
    profile.backlogs,
    profile.internships,
    profile.coding,
    profile.communication,
    profile.projectsCount,
    profile.certifications,
    profile.githubVerifiedScore,
    profile.targetRole,
    profile.technicalSkills,
  ]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("demo") === "1" && !localStorage.getItem("pathfinder_user")) {
      setUsername("Guest Student");
      setEmail("guest@pathfinder.ai");
      setIsAuthenticated(true);
      handleAuthLoginDetected("guest@pathfinder.ai", "Guest Student");
    }

    void fetchPrediction(profile);
    void fetchCohortAnalytics({ year: 2026, branch: "All", gender: "All", skill: "All" });

    const coldTimer = setTimeout(() => setIsServerWakingUp(true), 2500);
    fetch(`${API_BASE}/api/health`, { cache: "no-store" })
      .then((res) => {
        if (res.ok) {
          clearTimeout(coldTimer);
          setIsServerWakingUp(false);
        }
      })
      .catch(() => setIsServerWakingUp(true));

    const keepAlive = setInterval(() => {
      fetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch(() => { });
    }, 4 * 60 * 1000);

    const handleBackendStatus = (ev: Event) => {
      const status = (ev as CustomEvent<{ status?: string }>).detail?.status;
      if (status === "waking" || status === "offline") setIsServerWakingUp(true);
      if (status === "online") {
        clearTimeout(coldTimer);
        setIsServerWakingUp(false);
      }
    };
    window.addEventListener("pathfinder-backend-status", handleBackendStatus);

    return () => {
      clearTimeout(coldTimer);
      clearInterval(keepAlive);
      window.removeEventListener("pathfinder-backend-status", handleBackendStatus);
    };
  }, []);

  const handleLogin = async (user: {
    username: string;
    email: string;
    isNewUser?: boolean;
    bypassOnboarding?: boolean;
    is_owner?: boolean;
  }) => {
    const seq = ++loginSeqRef.current;

    // Inspect prior session BEFORE overwriting pathfinder_user so OAuth provider/tokens stay intact
    let prevAuthProvider = "";
    let prevIsOwner = false;
    try {
      const prevUser = JSON.parse(localStorage.getItem("pathfinder_user") || "{}");
      if (
        prevUser?.email &&
        String(prevUser.email).toLowerCase() === user.email.toLowerCase()
      ) {
        prevAuthProvider = String(prevUser.auth_provider || "");
        prevIsOwner = Boolean(prevUser.is_owner);
      }
    } catch { }
    const isOAuth =
      (prevAuthProvider === "google" || prevAuthProvider === "github") &&
      Boolean(getToken());

    // 1a. Reset cross-account caches synchronously so a previous student's state never leaks
    setIsAnalyzingResume(false);
    setResumeFeedback(null);
    setRoadmap(null);
    setCohortInsight(null);
    localStorage.removeItem("pathfinder_backend_profile");
    let matchedLocalDraft: Record<string, any> | null = null;
    try {
      const prevDraft = JSON.parse(localStorage.getItem("pathfinder_profile_draft") || "{}");
      if (prevDraft?.email && prevDraft.email.toLowerCase() === user.email.toLowerCase()) {
        if (prevDraft?.branch) matchedLocalDraft = prevDraft;
      } else {
        localStorage.removeItem("pathfinder_profile_draft");
        localStorage.removeItem(DEMO_FLAG_KEY);
        localStorage.removeItem("pathfinder_onboarding_draft");
      }
    } catch {
      localStorage.removeItem("pathfinder_profile_draft");
      localStorage.removeItem(DEMO_FLAG_KEY);
      localStorage.removeItem("pathfinder_onboarding_draft");
    }
    const prevSidEmail = localStorage.getItem("pathfinder_session_email");
    if (prevSidEmail && prevSidEmail.toLowerCase() !== user.email.toLowerCase()) {
      localStorage.setItem(
        "pathfinder_session_id",
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `pf-${createSecureSessionId()}`
      );
    }
    localStorage.setItem("pathfinder_session_email", user.email.toLowerCase());

    if (!isOAuth) {
      // Clear any previous account's bearer token synchronously before background login refresh
      clearToken();
    }

    // 1b. Immediately persist user session synchronously for instant dashboard entry
    const verifiedOwner = isOAuth
      ? typeof user.is_owner === "boolean"
        ? user.is_owner
        : prevIsOwner
      : false;
    const role = handleAuthLoginDetected(user.email, user.username, undefined, verifiedOwner);
    const userObj: Record<string, any> = {
      username: user.username,
      email: user.email,
      role: role,
      is_new_user: Boolean(user.isNewUser),
      is_owner: verifiedOwner,
    };
    if (isOAuth && prevAuthProvider) {
      userObj.auth_provider = prevAuthProvider;
    }
    localStorage.setItem("pathfinder_user", JSON.stringify(userObj));

    // 2. Commit identity, greeting, initial profile, and Dashboard visibility synchronously (<50ms)
    setUsername(user.username);
    setEmail(user.email);
    setUserRole(role);
    setMessages([
      {
        role: "assistant",
        content:
          role === "Guest"
            ? getRememberedGuestName()
              ? `Hi ${getRememberedGuestName()}! How can I help you today?`
              : "Hi! Welcome to Pathfinder! May I know your name?"
            : `Hi ${role}! What can I do for you?`,
      },
    ]);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("pathfinder:auth-change", {
          detail: {
            authenticated: true,
            role,
            honorificKey: toHonorificKey(role),
            email: user.email,
            username: user.username,
          },
        })
      );
    }

    // Guest mode: restore the guest's own edits saved before the last logout.
    let restoredGuestIsDemo: boolean | null = null;
    if (!matchedLocalDraft && user.email.toLowerCase() === GUEST_EMAIL) {
      const guestDraft = readGuestDraft();
      if (guestDraft) {
        matchedLocalDraft = guestDraft.profile;
        restoredGuestIsDemo = guestDraft.isDemo;
      }
    }

    let immediateProfile: StudentProfileState;
    let immediateIsDemo = false;
    if (user.bypassOnboarding && !matchedLocalDraft) {
      immediateProfile = {
        ...DEMO_GUEST_PROFILE,
        email: user.email,
        onboardingCompleted: true,
        wizardStep: 5,
      };
      immediateIsDemo = true;
      try {
        localStorage.setItem("pathfinder_profile_draft", JSON.stringify(immediateProfile));
      } catch { }
    } else if (matchedLocalDraft) {
      immediateProfile = {
        ...DEFAULT_STUDENT_PROFILE,
        ...matchedLocalDraft,
        fullName: pickCandidateFullName(matchedLocalDraft.fullName, user.username) || user.username,
        email: user.email,
        onboardingCompleted: true,
      };
      // Keep a sample draft marked as demo; a personal draft stays non-demo.
      immediateIsDemo =
        restoredGuestIsDemo ??
        (localStorage.getItem(DEMO_FLAG_KEY) === "1" || isDemoSampleProfile(matchedLocalDraft as StudentProfileState));
      if (restoredGuestIsDemo !== null) {
        try {
          localStorage.setItem("pathfinder_profile_draft", JSON.stringify(immediateProfile));
        } catch {
          // Storage blocked: the restored guest draft still applies for this session.
        }
      }
    } else {
      immediateProfile = {
        ...DEFAULT_STUDENT_PROFILE,
        fullName: pickCandidateFullName(user.username) || user.username,
        email: user.email,
        githubUrl: "",
        leetcodeUrl: "",
        codingProfiles: { github: "", leetcode: "", linkedin: "" },
        onboardingCompleted: true,
      };
      immediateIsDemo = true;
    }

    setProfile(immediateProfile);
    setDemoProfile(immediateIsDemo);
    setActiveTab("overview");
    if (typeof window !== "undefined") {
      try {
        const pathname = window.location.pathname.toLowerCase();
        if (pathname === "/login" || pathname === "/signin") {
          window.history.replaceState({}, "", "/?tab=overview");
        }
      } catch { }
    }
    setIsAuthenticated(true);
    if (isDemoSampleProfile(immediateProfile)) {
      setPrediction(readCachedLivePrediction(immediateProfile.email) ?? DEMO_SAMPLE_PREDICTION);
    }
    void fetchPrediction(immediateProfile);

    // 3. Synchronize Bearer token + cloud profile in the background without blocking dashboard UI entry
    const syncTask = (async () => {
      if (!isOAuth) {
        try {
          const loginResp = await fetchWithTimeout(
            `${API_BASE}/api/auth/login`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ username: user.username, email: user.email, device_key: getDeviceKey() }),
            },
            4500
          );
          if (loginSeqRef.current !== seq) return;
          if (loginResp.ok) {
            const authData = await loginResp.json();
            if (loginSeqRef.current !== seq) return;
            if (authData.token) {
              setToken(authData.token);
              if (authData.user) {
                localStorage.setItem(
                  "pathfinder_user",
                  JSON.stringify({
                    ...authData.user,
                    honorific: role,
                    is_new_user: Boolean(user.isNewUser ?? authData.is_new_user),
                  })
                );
                const resolved = handleAuthLoginDetected(
                  authData.user.email || user.email,
                  authData.user.username || user.username
                );
                setUserRole(resolved);
              }
            }
          }
        } catch { }
      }

      if (user.bypassOnboarding || loginSeqRef.current !== seq) return;

      try {
        const resp = await fetchWithTimeout(
          `${API_BASE}/api/profile?email=${encodeURIComponent(user.email)}`,
          {},
          4500
        );
        if (loginSeqRef.current !== seq) return;
        if (resp.ok) {
          const data = await resp.json();
          if (loginSeqRef.current !== seq) return;
          if (data && data.branch) {
            const restoredCodingProfiles = {
              ...(data.coding_profiles || {}),
              github: data.github_url ?? data.coding_profiles?.github ?? "",
              leetcode: data.leetcode_url ?? data.coding_profiles?.leetcode ?? "",
              linkedin: data.linkedin_url ?? data.coding_profiles?.linkedin ?? "",
            };
            const mappedSkills =
              Array.isArray(data.technicalSkills) && data.technicalSkills.length > 0
                ? data.technicalSkills
                : Array.isArray(data.technical_skills) && data.technical_skills.length > 0
                  ? data.technical_skills
                  : Array.isArray(data.skills) && data.skills.length > 0
                    ? data.skills
                    : DEFAULT_STUDENT_PROFILE.technicalSkills;
            const mappedBacklogs = data.active_backlogs ?? data.activeBacklogs ?? data.backlogs ?? 0;
            const mappedFullName =
              pickCandidateFullName(data.fullName ?? data.full_name, user.username) || user.username;
            const mapped: StudentProfileState = {
              ...DEFAULT_STUDENT_PROFILE,
              ...data,
              email: user.email,
              onboardingCompleted: true,
              wizardStep: data.wizard_step ?? data.wizardStep ?? 5,
              cgpa: data.cgpa ?? 0,
              backlogs: mappedBacklogs,
              activeBacklogs: mappedBacklogs,
              internships: data.internships ?? 0,
              coding: data.coding ?? 0,
              communication: data.communication ?? 0,
              projectsCount: data.projects_count ?? data.projectsCount ?? DEFAULT_STUDENT_PROFILE.projectsCount,
              technicalSkills: mappedSkills,
              skills: mappedSkills,
              certifications: Array.isArray(data.certifications)
                ? data.certifications
                : DEFAULT_STUDENT_PROFILE.certifications,
              targetRole: data.target_role || data.targetRole || DEFAULT_STUDENT_PROFILE.targetRole,
              targetTier: data.target_tier || data.targetTier || DEFAULT_STUDENT_PROFILE.targetTier,
              branch: data.branch || DEFAULT_STUDENT_PROFILE.branch,
              graduationYear: data.graduation_year || data.graduationYear || 2026,
              currentYear: data.current_year || data.currentYear || DEFAULT_STUDENT_PROFILE.currentYear,
              fullName: mappedFullName,
              college: data.college || "",
              course: data.course || "",
              yearSemester: data.year_semester || data.yearSemester || "",
              tenthPercentage: data.tenth_percentage ?? data.tenthPercentage ?? 0,
              twelfthPercentage: data.twelfth_percentage ?? data.twelfthPercentage ?? 0,
              percentage: data.percentage ?? 0,
              githubUrl: restoredCodingProfiles.github,
              leetcodeUrl: restoredCodingProfiles.leetcode,
              codingProfiles: restoredCodingProfiles,
            };
            setProfile(mapped);
            localStorage.setItem("pathfinder_profile_draft", JSON.stringify(mapped));
            setDemoProfile(false);
            void fetchPrediction(mapped);
          }
        }
      } catch (err) {
        console.warn("Could not retrieve backend profile on login:", err);
      }
    })();

    pendingAuthSyncRef.current = syncTask;
    void syncTask.finally(() => {
      if (pendingAuthSyncRef.current === syncTask) {
        pendingAuthSyncRef.current = null;
      }
    });
  };

  function markStoredUserOnboardingComplete() {
    try {
      const rawUser = localStorage.getItem("pathfinder_user");
      if (rawUser) {
        const parsedUser = JSON.parse(rawUser);
        if (parsedUser && parsedUser.is_new_user) {
          localStorage.setItem(
            "pathfinder_user",
            JSON.stringify({ ...parsedUser, is_new_user: false })
          );
        }
      }
    } catch { }
  }

  const handleSaveProfile = async (updated: StudentProfileState) => {
    const profileToSave = { ...updated, email: updated.email || email };
    profileRef.current = profileToSave;
    setProfile(profileToSave);
    setDemoProfile(false);
    localStorage.setItem("pathfinder_profile_draft", JSON.stringify(profileToSave));
    markStoredUserOnboardingComplete();

    try {
      if (pendingAuthSyncRef.current) {
        await Promise.race([
          pendingAuthSyncRef.current,
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
      const payload = {
        email: profileToSave.email,
        full_name: profileToSave.fullName,
        college: profileToSave.college,
        branch: profileToSave.branch,
        course: profileToSave.course,
        year_semester: profileToSave.yearSemester,
        tenth_percentage: profileToSave.tenthPercentage,
        twelfth_percentage: profileToSave.twelfthPercentage,
        cgpa: profileToSave.cgpa,
        percentage: profileToSave.percentage,
        semester_cgpas: profileToSave.semesterCgpas,
        backlogs: profileToSave.backlogs,
        history_of_backlogs: profileToSave.historyOfBacklogs,
        skills: profileToSave.technicalSkills || profileToSave.skills,
        tools: profileToSave.tools,
        languages: profileToSave.languages,
        projects_count: profileToSave.projectsCount,
        internships: profileToSave.internships,
        certifications: profileToSave.certifications,
        github_url: profileToSave.githubUrl ?? profileToSave.codingProfiles?.github ?? "",
        leetcode_url: profileToSave.leetcodeUrl ?? profileToSave.codingProfiles?.leetcode ?? "",
        linkedin_url: profileToSave.codingProfiles?.linkedin ?? "",
        coding_profiles: {
          ...(profileToSave.codingProfiles || {}),
          github: profileToSave.githubUrl ?? profileToSave.codingProfiles?.github ?? "",
          leetcode: profileToSave.leetcodeUrl ?? profileToSave.codingProfiles?.leetcode ?? "",
          linkedin: profileToSave.codingProfiles?.linkedin ?? "",
        },
        target_role: profileToSave.targetRole,
        target_tier: profileToSave.targetTier,
        target_domain: profileToSave.targetDomain,
        preferred_location: profileToSave.preferredLocation,
        expected_package: profileToSave.expectedPackage,
        preferred_company_type: profileToSave.preferredCompanyType,
        communication: profileToSave.communication,
        coding: profileToSave.coding,
        graduation_year: profileToSave.graduationYear,
        onboarding_completed: true,
        wizard_step: 5,
      };

      const saveResp = await fetchWithTimeout(
        `${API_BASE}/api/profile`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        6000
      );
      if (saveResp.ok) {
        toast.success("Profile saved and synchronized with AI engine!");
      }
    } catch (err) {
      console.warn("Backend save profile error:", err);
      toast.info("Profile saved locally and Dashboard recalculated.");
    }

    await fetchPrediction(profileToSave);
  };

  const handleUpdateTargetRole = (newRole: string) => {
    const updated = { ...profile, targetRole: newRole };
    setProfile(updated);
    void fetchPrediction(updated);
  };

  const fetchPrediction = async (
    p: StudentProfileState,
    overrides?: { atsScore?: number | null; githubScore?: number | null }
  ) => {
    if (predictionRetryTimerRef.current !== null) {
      window.clearTimeout(predictionRetryTimerRef.current);
      predictionRetryTimerRef.current = null;
    }
    const reqSeq = ++predictionReqSeqRef.current;
    if (isProfileUnconfigured(p)) {
      setPrediction(UNCONFIGURED_PREDICTION);
      setIsCalculating(false);
      return;
    }
    setIsCalculating(true);
    try {
      const githubUrl = (p.githubUrl ?? p.codingProfiles?.github ?? "").trim();
      const leetcodeUrl = (p.leetcodeUrl ?? p.codingProfiles?.leetcode ?? "").trim();
      const rawAts =
        overrides?.atsScore !== undefined
          ? overrides.atsScore
          : resumeFeedback?.score && resumeFeedback.score > 0
            ? resumeFeedback.score
            : (p.atsScore ?? null);
      const effectiveAts = rawAts != null && Number(rawAts) > 0 ? Number(rawAts) : null;
      const effectiveGithubScore =
        overrides?.githubScore !== undefined
          ? overrides.githubScore
          : p.githubVerifiedScore ?? null;
      const payload = {
        cgpa: p.cgpa,
        backlogs: p.backlogs,
        internships: p.internships,
        communication: p.communication,
        coding: p.coding,
        target_role: p.targetRole,
        target_tier: p.targetTier,
        branch: p.branch,
        graduation_year: p.graduationYear,
        skills: p.technicalSkills || p.skills || [],
        certifications: p.certifications || [],
        projects_count: p.projectsCount ?? 0,
        github_url: githubUrl,
        leetcode_url: leetcodeUrl,
        tenth_percentage: p.tenthPercentage ?? 0,
        twelfth_percentage: p.twelfthPercentage ?? 0,
        ats_score: effectiveAts,
        github_verified_score: effectiveGithubScore,
      };

      const [predResp, skillResp] = await Promise.allSettled([
        fetchWithTimeout(
          `${API_BASE}/api/predict`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
          45000
        ),
        fetchWithTimeout(
          `${API_BASE}/api/skill-gap`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
          45000
        ),
      ]);

      if (reqSeq !== predictionReqSeqRef.current) return;

      if (predResp.status === "fulfilled" && predResp.value.ok) {
        const predData = await predResp.value.json();
        if (reqSeq !== predictionReqSeqRef.current) return;
        let combined = { ...predData };

        if (skillResp.status === "fulfilled" && skillResp.value.ok) {
          const skillData = await skillResp.value.json();
          if (reqSeq !== predictionReqSeqRef.current) return;
          combined = {
            ...combined,
            strengths: skillData.strengths?.length ? skillData.strengths : combined.strengths,
            priorities: skillData.priorities?.length ? skillData.priorities : combined.priorities,
            breakdown: {
              ...combined.breakdown,
              ...skillData.category_breakdown,
            },
          };
        }
        setPrediction(combined);
        predictionRetryRef.current = 0;
        if (typeof combined.chance === "number") {
          writeCachedLivePrediction(p.email, combined);
          recordProgressEvent(
            "prediction",
            combined.chance,
            String(combined.label || "ML readiness"),
            `${p.branch || ""} · CGPA ${p.cgpa ?? "-"}`.trim()
          );
        }
      } else {
        fallbackPredict(p, effectiveAts, effectiveGithubScore, reqSeq);
      }
    } catch {
      if (reqSeq === predictionReqSeqRef.current) {
        const rawFallbackAts =
          overrides?.atsScore !== undefined
            ? overrides.atsScore
            : resumeFeedback?.score && resumeFeedback.score > 0
              ? resumeFeedback.score
              : (p.atsScore ?? null);
        const safeFallbackAts =
          rawFallbackAts != null && Number(rawFallbackAts) > 0 ? Number(rawFallbackAts) : null;
        fallbackPredict(
          p,
          safeFallbackAts,
          overrides?.githubScore !== undefined ? overrides.githubScore : p.githubVerifiedScore ?? null,
          reqSeq
        );
      }
    } finally {
      if (reqSeq === predictionReqSeqRef.current) {
        setIsCalculating(false);
      }
    }
  };

  // Never invent a local percentage for user profiles. If the Guest demo profile is still
  // waiting for the waking Render backend, keep its cached sample prediction visible while retrying.
  const fallbackPredict = (
    p: StudentProfileState,
    _atsScore?: number | null,
    _githubScore?: number | null,
    reqSeq?: number
  ) => {
    if (reqSeq !== undefined && reqSeq !== predictionReqSeqRef.current) return;
    if (isDemoSampleProfile(p)) {
      // Keep the last live value on failure; never fall back to a canned number.
      setPrediction(readCachedLivePrediction(p.email) ?? DEMO_SAMPLE_PREDICTION);
    } else {
      setPrediction({
        chance: null,
        label: PREDICTION_WAKING_LABEL,
        tone: "focus",
        strengths: [],
        priorities: [
          "The hybrid score server is starting up. Your live Random Forest + evidence rubric score will appear automatically — no estimated number is shown in the meantime.",
        ],
        breakdown: {},
      });
    }
    if (predictionRetryRef.current < 4) {
      predictionRetryRef.current += 1;
      predictionRetryTimerRef.current = window.setTimeout(() => {
        predictionRetryTimerRef.current = null;
        if (reqSeq === undefined || reqSeq === predictionReqSeqRef.current) {
          void fetchPrediction(p);
        }
      }, 6000 * predictionRetryRef.current);
    }
  };

  // 2. Roadmap State
  const [roadmap, setRoadmap] = useState<RoadmapData | null>(null);
  const [isRoadmapLoading, setIsRoadmapLoading] = useState(false);

  const fetchRoadmap = async () => {
    setIsRoadmapLoading(true);
    try {
      const resp = await fetchWithTimeout(
        `${API_BASE}/api/ai/roadmap`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cgpa: profile.cgpa,
            backlogs: profile.backlogs,
            internships: profile.internships,
            communication: profile.communication,
            coding: profile.coding,
            target_role: profile.targetRole,
            target_tier: profile.targetTier,
            branch: profile.branch,
            graduation_year: profile.graduationYear,
          }),
        },
        60000
      );
      if (resp.ok) {
        const data = await resp.json();
        setRoadmap(data);
        toast.success("6-Week Placement Roadmap regenerated!");
      } else {
        toast.error(
          resp.status === 503
            ? "Roadmap server is waking up. Showing the starter plan; try Regenerate in a few seconds."
            : `Could not generate your roadmap (HTTP ${resp.status}). Showing the starter plan.`
        );
      }
    } catch (err) {
      console.warn("Roadmap API error, using structured local plan", err);
    } finally {
      setIsRoadmapLoading(false);
    }
  };

  // 3. AI Coach Messages
  const [messages, setMessages] = useState<Message[]>(() => {
    const initialRole = typeof window !== "undefined" ? getUserRole() : "Boss";
    return [
      {
        role: "assistant",
        content: `Hi ${initialRole}, I'm your Pathfinder AI agent, how can I help you?`,
      },
    ];
  });
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [isChatWakingUp, setIsChatWakingUp] = useState(false);
  const [isGlobalServerWakingUp, setIsGlobalServerWakingUp] = useState(false);
  const chatAbortRef = useRef<AbortController | null>(null);
  const isChatSendingRef = useRef(false);

  useEffect(() => {
    const handleBackendStatusEvent = (e: Event) => {
      const status = (e as CustomEvent)?.detail?.status;
      setIsGlobalServerWakingUp(status === "waking");
    };
    window.addEventListener("pathfinder-backend-status", handleBackendStatusEvent);

    return () => {
      window.removeEventListener("pathfinder-backend-status", handleBackendStatusEvent);
    };
  }, []);

  const handleStopChat = () => {
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
    isChatSendingRef.current = false;
    setIsChatLoading(false);
    setIsChatWakingUp(false);
  };

  const handleSendMessage = async (
    userText: string,
    customHistory?: Message[],
    originTab?: string,
    cardContext?: string
  ) => {
    const trimmed = userText.trim();
    if (!trimmed || isChatSendingRef.current) return;
    isChatSendingRef.current = true;

    startTransition(() => {
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      setIsChatLoading(true);
      setIsChatWakingUp(false);
    });

    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
    }
    const abortCtrl = new AbortController();
    chatAbortRef.current = abortCtrl;

    const coldStartTimer = setTimeout(() => {
      setIsChatWakingUp(true);
    }, 8000);

    const currentBase = customHistory || messages;
    const cleanHistory = currentBase
      .filter((m, idx) => !(idx === 0 && m.role === "assistant"))
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));

    const effectiveTab = originTab || activeTab;
    const tabKnowledge = getTabKnowledge(effectiveTab);

    const chatPayload = {
      message: trimmed,
      history: cleanHistory,
      profile: {
        cgpa: profile.cgpa,
        backlogs: profile.backlogs,
        internships: profile.internships,
        communication: profile.communication,
        coding: profile.coding,
        target_role: profile.targetRole,
        target_tier: profile.targetTier,
        branch: profile.branch,
      },
      active_tab: effectiveTab,
      page_context: {
        activeTabTitle: tabKnowledge?.title || effectiveTab,
        screenName: tabKnowledge?.title || effectiveTab,
        screenPurpose: tabKnowledge?.purpose || "",
        cardContext: cardContext || "",
        honorific: getUserRole(),
        userName: username,
        userEmail: email,
        placementReadinessChance:
          prediction.chance !== null ? `${prediction.chance}%` : "Unconfigured",
        placementReadinessLabel: prediction.label,
        candidateBranch: profile.branch,
        targetRole: profile.targetRole,
        cgpa: profile.cgpa,
        backlogs: profile.backlogs,
        internships: profile.internships,
        codingConfidence: profile.coding,
        communicationRating: profile.communication,
        cohortYear: cohortFilters.year,
        cohortBranch: cohortFilters.branch,
      },
    };

    const streamBackend = async (): Promise<boolean> => {
      try {
        let voiceReplyEnabled = true;
        try {
          const stored = localStorage.getItem("pathfinder_voice_reply_enabled");
          if (stored !== null) voiceReplyEnabled = stored === "true";
        } catch { }

        const ragPrompt = buildRagGeminiSystemPrompt({
          query: trimmed,
          profile: chatPayload.profile,
          honorific: getUserRole(),
          activeTab: effectiveTab,
          readinessChance:
            prediction.chance !== null ? `${prediction.chance}%` : "Unconfigured",
        });

        let hasAppendedLivePlaceholder = false;
        const liveReply = await geminiLive.sendTurn(trimmed, {
          systemPrompt: ragPrompt,
          speakAudio: voiceReplyEnabled,
          callbacks: {
            onToken: (fullText: string) => {
              if (abortCtrl.signal.aborted) return;
              clearTimeout(coldStartTimer);
              setIsChatWakingUp(false);
              if (!hasAppendedLivePlaceholder) {
                hasAppendedLivePlaceholder = true;
                startTransition(() => {
                  setMessages((prev) => [...prev, { role: "assistant", content: fullText }]);
                });
              } else {
                startTransition(() => {
                  setMessages((prev) => {
                    const updated = [...prev];
                    if (updated.length > 0 && updated[updated.length - 1].role === "assistant") {
                      updated[updated.length - 1] = {
                        ...updated[updated.length - 1],
                        content: fullText,
                      };
                    }
                    return updated;
                  });
                });
              }
            },
          },
        });

        if (liveReply && liveReply.trim().length >= 5) {
          clearTimeout(coldStartTimer);
          setIsChatWakingUp(false);
          if (!hasAppendedLivePlaceholder) {
            startTransition(() => {
              setMessages((prev) => [...prev, { role: "assistant", content: liveReply.trim() }]);
            });
          }
          return true;
        }
      } catch (liveErr) {
        console.warn("[Home] Gemini Live WebSocket stream notice, trying SSE backup:", liveErr);
      }

      try {
        const resp = await fetch(`${API_BASE}/api/chat/stream`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-ID": getSessionId(),
          },
          signal: abortCtrl.signal,
          body: JSON.stringify(chatPayload),
        });

        if (!resp.ok || !resp.body) {
          return false;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let accumulated = "";
        let hasAppendedPlaceholder = false;
        let streamErrored = false;
        let streamDone = false;
        let finalSource: "ai" | "fallback" | null = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (abortCtrl.signal.aborted) {
            reader.cancel().catch(() => { });
            return true;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmedLine = line.trim();
            if (!trimmedLine.startsWith("data:")) continue;
            const jsonStr = trimmedLine.replace(/^data:\s*/, "").trim();
            if (!jsonStr) continue;

            try {
              const parsed = JSON.parse(jsonStr);
              const parsedSource: "ai" | "fallback" | null =
                parsed.source === "fallback" || parsed.fallback === true
                  ? "fallback"
                  : parsed.source === "ai" || parsed.fallback === false
                    ? "ai"
                    : null;
              if (parsedSource) {
                finalSource = parsedSource;
              }
              if (parsed.error) {
                streamErrored = true;
                streamDone = true;
                break;
              }
              if (parsed.token) {
                clearTimeout(coldStartTimer);
                setIsChatWakingUp(false);
                accumulated += parsed.token;
                const currentContent = accumulated;
                const currentSource: "ai" | "fallback" = finalSource ?? "ai";

                if (!hasAppendedPlaceholder) {
                  hasAppendedPlaceholder = true;
                  startTransition(() => {
                    setMessages((prev) => [
                      ...prev,
                      { role: "assistant", content: currentContent, source: currentSource },
                    ]);
                  });
                } else {
                  startTransition(() => {
                    setMessages((prev) => {
                      const updated = [...prev];
                      if (updated.length > 0 && updated[updated.length - 1].role === "assistant") {
                        updated[updated.length - 1] = {
                          ...updated[updated.length - 1],
                          content: currentContent,
                          source: currentSource,
                        };
                      }
                      return updated;
                    });
                  });
                }
              } else if (parsedSource && hasAppendedPlaceholder) {
                const updatedSource = parsedSource;
                startTransition(() => {
                  setMessages((prev) => {
                    const updated = [...prev];
                    if (updated.length > 0 && updated[updated.length - 1].role === "assistant") {
                      updated[updated.length - 1] = {
                        ...updated[updated.length - 1],
                        source: updatedSource,
                      };
                    }
                    return updated;
                  });
                });
              }
              if (parsed.done) {
                streamDone = true;
                break;
              }
            } catch { }
          }
          if (streamDone) break;
        }

        if (streamErrored) {
          reader.cancel().catch(() => { });
          if (hasAppendedPlaceholder) {
            startTransition(() => {
              setMessages((prev) => {
                if (prev.length > 0 && prev[prev.length - 1].role === "assistant") {
                  return prev.slice(0, -1);
                }
                return prev;
              });
            });
          }
          return false;
        }

        const isSubstantialStream = accumulated.trim().length >= 10;
        if (!isSubstantialStream && hasAppendedPlaceholder) {
          startTransition(() => {
            setMessages((prev) => {
              if (prev.length > 0 && prev[prev.length - 1].role === "assistant") {
                return prev.slice(0, -1);
              }
              return prev;
            });
          });
        }
        return isSubstantialStream;
      } catch (err: any) {
        if (abortCtrl.signal.aborted) return true;
        return false;
      }
    };

    const callBackend = async (
      isRetry = false
    ): Promise<{ reply: string; source: "ai" | "fallback" } | null> => {
      try {
        const resp = await fetchWithTimeout(
          `${API_BASE}/api/chat`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Session-ID": getSessionId(),
            },
            signal: abortCtrl.signal,
            body: JSON.stringify(chatPayload),
          },
          60000
        );

        if (resp.ok) {
          const data = await resp.json();
          if (data.reply && data.reply.trim()) {
            const replySource: "ai" | "fallback" =
              data.source === "fallback" || data.fallback === true ? "fallback" : "ai";
            return { reply: data.reply.trim(), source: replySource };
          }
        }

        if (resp.status === 429) {
          const errData = await resp.json().catch(() => null);
          if (errData && errData.detail) {
            return { reply: String(errData.detail), source: "fallback" };
          }
        }

        if (!isRetry && resp.status >= 500) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return callBackend(true);
        }

        return null;
      } catch (err: any) {
        if (abortCtrl.signal.aborted) {
          return null;
        }
        if (!isRetry) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return callBackend(true);
        }
        return null;
      }
    };

    try {
      const streamSuccess = await streamBackend();
      clearTimeout(coldStartTimer);
      setIsChatWakingUp(false);

      if (abortCtrl.signal.aborted) {
        return;
      }

      if (!streamSuccess) {
        const backendRes = await callBackend(false);
        if (abortCtrl.signal.aborted) return;

        startTransition(() => {
          if (backendRes) {
            setMessages((prev) => [
              ...prev,
              { role: "assistant", content: backendRes.reply, source: backendRes.source },
            ]);
          } else {
            const instantReply = getCareerAgentResponse(trimmed, cleanHistory, profile, getUserRole());
            setMessages((prev) => [
              ...prev,
              { role: "assistant", content: instantReply, source: "fallback" },
            ]);
          }
        });
      }
    } catch (err: any) {
      clearTimeout(coldStartTimer);
      setIsChatWakingUp(false);
      if (abortCtrl.signal.aborted) {
        return;
      }
      const instantReply = getCareerAgentResponse(trimmed, cleanHistory, profile, getUserRole());
      startTransition(() => {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: instantReply, source: "fallback" },
        ]);
      });
    } finally {
      clearTimeout(coldStartTimer);
      isChatSendingRef.current = false;
      startTransition(() => {
        setIsChatLoading(false);
        setIsChatWakingUp(false);
      });
      chatAbortRef.current = null;
    }
  };

  const handleAskCoach = (query: string, originTab?: string, cardContext?: string) => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;
    // Unlock WebAudio synchronously inside user click so Coach reply plays immediately on 1st click
    audioEngine.unlockAudio();
    const fromTab = originTab || activeTab;
    const tabKnowledge = getTabKnowledge(fromTab);
    window.dispatchEvent(
      new CustomEvent("das-ask-coach", {
        detail: {
          query: trimmedQuery,
          originTab: fromTab,
          cardContext: cardContext || "",
          pageContext: {
            activeTab: fromTab,
            activeTabTitle: tabKnowledge?.title || fromTab,
            screenName: tabKnowledge?.title || fromTab,
            screenPurpose: tabKnowledge?.purpose || "",
            cardContext: cardContext || "",
            honorific: getUserRole(),
            userName: username,
            userEmail: email,
            placementReadinessChance:
              prediction.chance !== null ? `${prediction.chance}%` : "Unconfigured",
            placementReadinessLabel: prediction.label,
            candidateBranch: profile.branch,
            targetRole: profile.targetRole,
            cgpa: profile.cgpa,
            backlogs: profile.backlogs,
            internships: profile.internships,
            codingConfidence: profile.coding,
            communicationRating: profile.communication,
            cohortYear: cohortFilters.year,
            cohortBranch: cohortFilters.branch,
          },
        },
      })
    );
  };

  const handleRegenerateChat = () => {
    if (isChatSendingRef.current) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        const lastUserText = messages[i].content;
        const priorMessages = messages.slice(0, i);
        setMessages(priorMessages);
        void handleSendMessage(lastUserText, priorMessages);
        break;
      }
    }
  };

  // 4. Cohort Analytics State
  const [cohortFilters, setCohortFilters] = useState({
    year: 2026,
    branch: "All",
    gender: "All",
    skill: "All",
  });
  const [cohortAnalytics, setCohortAnalytics] = useState<CohortAnalyticsData | null>(
    FALLBACK_COHORT_ANALYTICS as unknown as CohortAnalyticsData
  );
  const [isSummarizingCohort, setIsSummarizingCohort] = useState(false);
  const [cohortInsight, setCohortInsight] = useState<{
    headline: string;
    summary: string;
    actions: string[];
  } | null>(null);

  const fetchCohortAnalytics = async (f = cohortFilters) => {
    try {
      const q = new URLSearchParams({
        year: f.year.toString(),
        branch: f.branch,
        gender: f.gender,
        skill: f.skill,
      });
      const resp = await fetchWithTimeout(`${API_BASE}/api/analytics?${q.toString()}`, {}, 18000);
      if (resp.ok) {
        const data = await resp.json();
        setCohortAnalytics(data);
      }
    } catch (err) {
      console.warn("Analytics fetch error:", err);
    }
  };

  const handleSummarizeCohort = async () => {
    setIsSummarizingCohort(true);
    try {
      const q = new URLSearchParams({
        year: cohortFilters.year.toString(),
        branch: cohortFilters.branch,
        gender: cohortFilters.gender,
        skill: cohortFilters.skill,
      });
      const resp = await fetchWithTimeout(
        `${API_BASE}/api/ai/cohort-insight?${q.toString()}`,
        { method: "POST" },
        60000
      );
      if (resp.ok) {
        const data = await resp.json();
        setCohortInsight(data);
        toast.success("Cohort intelligence summary generated!");
      } else {
        toast.error(
          resp.status === 503
            ? "Pathfinder server is waking up. Please press Summarize again in a few seconds."
            : "Unable to generate cohort AI summary right now. Please retry."
        );
      }
    } catch (err) {
      console.warn("Cohort insight error:", err);
      toast.error("Cohort insight request failed or timed out. Please retry.");
    } finally {
      setIsSummarizingCohort(false);
    }
  };

  // 5. Resume Feedback State
  const [resumeFeedback, setResumeFeedback] = useState<ResumeFeedbackData | null>(null);
  const [isAnalyzingResume, setIsAnalyzingResume] = useState(false);

  const handleAnalyzeResume = async (file: File | null, text: string) => {
    const scanLoginSeq = loginSeqRef.current;
    setIsAnalyzingResume(true);
    try {
      const formData = new FormData();
      if (file) formData.append("file", file);
      if (text) formData.append("resume_text", text);

      const resp = await fetchWithTimeout(
        `${API_BASE}/api/ai/resume`,
        {
          method: "POST",
          body: formData,
        },
        60000
      );
      if (loginSeqRef.current !== scanLoginSeq) return;
      if (resp.ok) {
        const data = await resp.json();
        if (loginSeqRef.current !== scanLoginSeq) return;
        setResumeFeedback(data);
        toast.success("Senior Hiring Manager ATS audit complete!");
        if (typeof data?.score === "number" && data.score > 0) {
          recordProgressEvent("ats", data.score, "ATS resume scan", file?.name || "Pasted resume text");
          const nextProfile: StudentProfileState = {
            ...profileRef.current,
            atsScore: data.score,
          };
          profileRef.current = nextProfile;
          setProfile(nextProfile);
          localStorage.setItem("pathfinder_profile_draft", JSON.stringify(nextProfile));
          void fetchPrediction(nextProfile, { atsScore: data.score });
        }
      } else {
        let errDetail = "Resume analysis could not be completed. Please check your document.";
        try {
          const errJson = await resp.json();
          if (errJson?.detail && typeof errJson.detail === "string") {
            errDetail = errJson.detail;
          }
        } catch { }
        if (loginSeqRef.current === scanLoginSeq) {
          toast.error(errDetail);
        }
      }
    } catch (err) {
      if (loginSeqRef.current !== scanLoginSeq) return;
      console.warn("Resume analysis warning:", err);
      toast.error("Resume scanner timed out or backend is waking up. Please try again in a few seconds.");
    } finally {
      if (loginSeqRef.current === scanLoginSeq) {
        setIsAnalyzingResume(false);
      }
    }
  };

  // Downloads
  const handleDownloadCSV = () => {
    toast.success("Exporting cohort analytics spreadsheet (CSV)...");
    const q = new URLSearchParams({
      year: cohortFilters.year.toString(),
      branch: cohortFilters.branch,
      gender: cohortFilters.gender,
      skill: cohortFilters.skill,
    });
    window.open(`${API_BASE}/api/export/csv?${q.toString()}`, "_blank", "noopener,noreferrer");
  };

  const handleDownloadPDF = () => {
    toast.success("Generating cohort placement intelligence PDF report...");
    const q = new URLSearchParams({
      year: cohortFilters.year.toString(),
      branch: cohortFilters.branch,
      gender: cohortFilters.gender,
      skill: cohortFilters.skill,
    });
    window.open(`${API_BASE}/api/export/pdf?${q.toString()}`, "_blank", "noopener,noreferrer");
  };

  const handleDownloadResumePDF = async () => {
    if (!resumeFeedback) {
      toast.error("Upload or paste your resume first to generate the Senior ATS Audit PDF.");
      return;
    }
    try {
      const resp = await fetchWithTimeout(
        `${API_BASE}/api/export/resume-pdf`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(resumeFeedback),
        },
        20000
      );
      if (resp.ok) {
        const blob = await resp.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "pathfinder-ats-resume-audit.pdf";
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        toast.success("Downloaded Senior Hiring Manager & Deloitte ATS Audit PDF!");
      } else {
        toast.error("Failed to generate ATS Audit PDF. Please try again.");
      }
    } catch {
      toast.error("Unable to download ATS Audit PDF right now.");
    }
  };

  const handleLogout = () => {
    loginSeqRef.current++;
    setIsAnalyzingResume(false);
    predictionReqSeqRef.current++;
    if (predictionRetryTimerRef.current !== null) {
      window.clearTimeout(predictionRetryTimerRef.current);
      predictionRetryTimerRef.current = null;
    }
    predictionRetryRef.current = 0;
    pendingAuthSyncRef.current = null;
    void fetchWithTimeout(`${API_BASE}/api/auth/logout`, { method: "POST" }, 2000).catch(() => { });
    localStorage.removeItem("pathfinder_user");
    clearToken();
    setServerIsOwner(false);
    localStorage.removeItem("pathfinder_profile");
    localStorage.removeItem("pathfinder_profile_draft");
    localStorage.removeItem(DEMO_FLAG_KEY);
    localStorage.removeItem("pathfinder_onboarding_draft");
    localStorage.removeItem("pathfinder_backend_profile");
    localStorage.removeItem("pathfinder_session_id");
    localStorage.removeItem("pathfinder_session_email");
    localStorage.removeItem("userEmail");
    localStorage.removeItem("userName");
    localStorage.removeItem("userRole");
    localStorage.removeItem("isOwner");
    localStorage.removeItem("das_mode");
    localStorage.removeItem("das_honorific_override");
    clearRememberedGuestName();
    clearSessionMonitor();
    if (typeof window !== "undefined") {
      (window as any).__DAS_PAGE_CONTEXT__ = {
        isAuthenticated: false,
        activeTab: "login",
        timestamp: Date.now(),
      };
    }
    setIsAuthenticated(false);
    setAuthView("landing");
    setActiveTab("profile");
    setResumeFeedback(null);
    setRoadmap(null);
    setCohortInsight(null);
    setProfile(DEFAULT_STUDENT_PROFILE);
    setPrediction(UNCONFIGURED_PREDICTION);
    setIsDemoProfile(true);
    setUserRole("student");
    if (typeof window !== "undefined") {
      try {
        window.history.replaceState({}, "", "/");
      } catch { }
      document.title = "Pathfinder 2.0 · Autonomous AI Career Intelligence";
      window.dispatchEvent(
        new CustomEvent("pathfinder:auth-change", { detail: { authenticated: false } })
      );
    }
    try {
      const targetOrigin = new URL(document.referrer || window.location.href).origin;
      window.parent.postMessage({ type: "PATHFINDER_LOGOUT" }, targetOrigin);
    } catch { }
  };

  const isProfilePartiallyIncomplete =
    Boolean(profile.onboardingCompleted) &&
    (!profile.githubUrl ||
      !profile.leetcodeUrl ||
      !profile.certifications ||
      profile.certifications.length === 0);

  const handleClearDemoProfile = () => {
    const cleanGuest = {
      ...EMPTY_GUEST_PROFILE,
      email: email || "guest@pathfinder.ai",
    };
    setProfile(cleanGuest);
    try {
      localStorage.setItem("pathfinder_profile_draft", JSON.stringify(cleanGuest));
    } catch { }
    setDemoProfile(false);
    setPrediction(UNCONFIGURED_PREDICTION);
    setActiveTab("profile");
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast.info("Cleared sample data — enter your own academic details below.");
  };

  const handleLoadDemoProfile = () => {
    const sampleGuest = {
      ...DEMO_GUEST_PROFILE,
      email: email || "guest@pathfinder.ai",
      onboardingCompleted: true,
      wizardStep: 5,
    };
    setProfile(sampleGuest);
    try {
      localStorage.setItem("pathfinder_profile_draft", JSON.stringify(sampleGuest));
    } catch { }
    setDemoProfile(true);
    setPrediction(readCachedLivePrediction(sampleGuest.email) ?? DEMO_SAMPLE_PREDICTION);
    void fetchPrediction(sampleGuest);
    toast.success("Loaded Demo Profile (Sample).");
  };

  // 1. LANDING & AUTH SCREEN
  if (oauthSigningIn && !isAuthenticated) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-transparent text-[#f8fafc]">
        <p className="animate-pulse text-sm font-medium tracking-wide">Signing you in...</p>
      </div>
    );
  }
  if (!isAuthenticated) {
    if (authView === "login") {
      return (
        <SignInPage
          onLogin={handleLogin}
          initialError={oauthError}
          onBack={openLandingView}
        />
      );
    }
    return (
      <ComputeLandingPage
        onNavigateLogin={openLoginView}
        onGuestLogin={() =>
          handleLogin({
            username: "Guest Student",
            email: "guest@pathfinder.ai",
            bypassOnboarding: true,
          })
        }
      />
    );
  }

  // 2. MAIN DASHBOARD & PLATFORM NAVIGATION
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
                initial={{ opacity: 0, y: 12 }}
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
}