import type { Dispatch, SetStateAction } from "react";
import type { TabId } from "@/components/dashboard/DashboardHeader";
import { presenterEngine } from "@/agent/presenterEngine";
import { toast } from "sonner";
import type { StudentProfileState } from "@/types/profile";
import type { PredictionView } from "./predictionCache";
import { ignoreError } from "@/lib/ignoreError";

type HomeAgentEventDependencies = {
  setActiveTab: Dispatch<SetStateAction<TabId>>;
  setFocusOnDas: Dispatch<SetStateAction<boolean>>;
  setInterviewMode: Dispatch<SetStateAction<"company" | "defense">>;
  setInterviewWorkspace: Dispatch<SetStateAction<"coding" | "mock">>;
  setShowOnePageResume: Dispatch<SetStateAction<boolean>>;
  setProfile: Dispatch<SetStateAction<StudentProfileState>>;
  setUsername: Dispatch<SetStateAction<string>>;
  setPrediction: Dispatch<SetStateAction<PredictionView>>;
  handleLaunchMockInterview: (companyName: string, roleTitle: string) => void;
  handleClearDemoProfile: () => void;
  handleLoadDemoProfile: () => void;
  fetchPrediction: (profile: StudentProfileState) => Promise<void>;
};

export function registerHomeAgentEvents({
  setActiveTab,
  setFocusOnDas,
  setInterviewMode,
  setInterviewWorkspace,
  setShowOnePageResume,
  setProfile,
  setUsername,
  setPrediction,
  handleLaunchMockInterview,
  handleClearDemoProfile,
  handleLoadDemoProfile,
  fetchPrediction,
}: HomeAgentEventDependencies) {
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
      } catch (error) {
        ignoreError(error);
      }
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

  const handleAgentAction = (event: Event) => {
    const customEvent = event as CustomEvent;
    const { toolName, args } = customEvent.detail || {};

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
}
