import { useEffect, useState } from "react";
import type { TabId } from "@/components/dashboard/DashboardHeader";
import { DAS_LAYOUT, type DasLayoutMode } from "@/agent/AgentLayout";
import { presenterEngine } from "@/agent/presenterEngine";
import type { PresenterState } from "@/agent/presenterEngine";
import { ignoreError } from "@/lib/ignoreError";

export function usePresenterState() {
  const [presenterState, setPresenterState] = useState<PresenterState>(() =>
    presenterEngine.getState()
  );
  useEffect(() => presenterEngine.subscribe(setPresenterState), []);
  return presenterState;
}

export function useHomeDashboardState(initialTab?: TabId) {
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    if (initialTab) return initialTab;
    if (typeof window !== "undefined") {
      const pathname = window.location.pathname.toLowerCase();
      if (pathname.includes("blueprint")) return "projects";
      if (pathname.includes("resume")) return "resume";
      if (pathname.includes("interview")) return "interview";
      const params = new URLSearchParams(window.location.search);
      const tab = params.get("tab");
      if (
        tab &&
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
        ].includes(tab)
      ) {
        return tab as TabId;
      }
      if (tab === "defense" || tab === "viva" || tab === "mock-interview") return "interview";
      if (tab === "missions") return "skills";
      if (tab === "action") return "overview";
    }
    return "overview";
  });
  const [focusOnDas, setFocusOnDas] = useState(false);
  const [dasLayoutMode, setDasLayoutMode] = useState<DasLayoutMode>(() => {
    if (typeof window !== "undefined") {
      try {
        const param = new URLSearchParams(window.location.search).get("dasLayout");
        if (param === "docked" || param === "background") return param;
      } catch (error) {
        ignoreError(error);
      }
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

  return {
    activeTab,
    setActiveTab,
    focusOnDas,
    setFocusOnDas,
    dasLayoutMode,
    setDasLayoutMode,
    isDasSpeaking,
    setIsDasSpeaking,
    isStageDockedOpen,
    setIsStageDockedOpen,
  };
}
