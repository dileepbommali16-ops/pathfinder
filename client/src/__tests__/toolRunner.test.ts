import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  PATHFINDER_TOOLS,
  tryExecuteClientAutomationIntent,
  executeWebsiteControl,
  extractRequestedSlides,
  getOfflineSlideExplanation,
  runTool,
} from "../agent/toolRunner";
import { codingStudioController } from "../agent/codingStudioController";
import { presenterEngine } from "../agent/presenterEngine";
import {
  startSessionMonitor,
  recordSlideVisit,
  recordUserActivity,
  getActivitySnapshot,
  clearSessionMonitor,
} from "../lib/activityMonitor";

describe("toolRunner & internal DAS automations", () => {
  beforeEach(() => {
    codingStudioController.registerHandler(null);
  });

  it("excludes external website/Google/LinkedIn tools while keeping internal tools", () => {
    const names = PATHFINDER_TOOLS.flatMap((t) => t.functionDeclarations.map((d) => d.name));
    expect(names).not.toContain("open_external_website_or_google_search");
    expect(names).not.toContain("return_to_pathfinder_page");
    expect(names).toContain("navigate_dashboard_tab");
    expect(names).toContain("update_student_profile");
    expect(names).toContain("click_element");
    expect(names).toContain("read_page");
  });

  it("handles internal tab/profile/compiler/progress commands and ignores external site commands", async () => {
    expect(tryExecuteClientAutomationIntent("open live coding arena")).toBe(true);
    expect(tryExecuteClientAutomationIntent("open my progress")).toBe(true);
    expect(tryExecuteClientAutomationIntent("blueprints open chesi cheppu")).toBe(true);
    expect(tryExecuteClientAutomationIntent("set my cgpa to 8.9")).toBe(true);
    expect(tryExecuteClientAutomationIntent("open c compiler")).toBe(true);
    expect(tryExecuteClientAutomationIntent("c compiler open chey")).toBe(true);
    expect(tryExecuteClientAutomationIntent("open python compiler")).toBe(true);
    expect(tryExecuteClientAutomationIntent("run code")).toBe(true);
    expect(tryExecuteClientAutomationIntent("close compiler")).toBe(true);
    expect(tryExecuteClientAutomationIntent("open gmail")).toBe(false);
    expect(tryExecuteClientAutomationIntent("open youtube")).toBe(false);
  });

  it("invokes codingStudioController immediately for compiler open intents", async () => {
    const dispatched: Array<Record<string, any>> = [];
    codingStudioController.registerHandler(async (args) => {
      dispatched.push(args);
      return { ok: true, action: args.action, language: args.language };
    });

    expect(tryExecuteClientAutomationIntent("open c compiler")).toBe(true);
    expect(tryExecuteClientAutomationIntent("open compiler")).toBe(true);
    await Promise.resolve();

    expect(dispatched[0]).toMatchObject({
      action: "switch_language",
      language: "c",
      auto_run: false,
    });
    expect(dispatched[1]).toMatchObject({
      action: "open",
      language: "python",
      auto_run: false,
    });
  });

  it("should navigate dashboard tabs cleanly", () => {
    const res = runTool("navigate_dashboard_tab", { tabName: "interview" });
    expect(res.status).toBe("navigated");
    expect(res.navigated).toBe(true);
  });

  it("supports relative slide stepping, back-to-front tours, directional scrolling, and avoids false blueprint hijacks", () => {
    expect(tryExecuteClientAutomationIntent("next slide")).toBe(true);
    expect(tryExecuteClientAutomationIntent("previous slide")).toBe(true);
    expect(tryExecuteClientAutomationIntent("first slide")).toBe(true);
    expect(tryExecuteClientAutomationIntent("last slide")).toBe(true);
    expect(tryExecuteClientAutomationIntent("back to front")).toBe(true);
    expect(tryExecuteClientAutomationIntent("next language")).toBe(true);
    expect(tryExecuteClientAutomationIntent("previous language")).toBe(true);
    // Must NOT hijack normal coding explanations into Slide 04 blueprints
    expect(tryExecuteClientAutomationIntent("explain this easy c problem")).toBe(false);

    const nextRes = executeWebsiteControl({ action: "next_slide" });
    expect(nextRes.ok).toBe(true);
    expect(nextRes.action).toBe("next_slide");
  });

  it("recognizes tour and profile-update phrases after regex simplification", () => {
    expect(extractRequestedSlides("tour the dashboard")).toHaveLength(6);
    expect(extractRequestedSlides("present all slides")).toHaveLength(6);
    expect(tryExecuteClientAutomationIntent("change cgpa = 8.5")).toBe(true);
    expect(tryExecuteClientAutomationIntent("set backlogs as 2")).toBe(true);
    expect(tryExecuteClientAutomationIntent("set internships to 1")).toBe(true);
    expect(tryExecuteClientAutomationIntent("blueprint #5")).toBe(true);
  });

  it("routes the exact typed slide command and supplies a two-line offline explanation", () => {
    const command = "go to slide 4 and explain in 2 lines";
    expect(extractRequestedSlides(command)).toEqual(["projects"]);
    expect(tryExecuteClientAutomationIntent(command)).toBe(true);

    const reply = getOfflineSlideExplanation("projects");
    expect(reply.split("\n")).toHaveLength(2);
    expect(reply).toContain("Slide 04 — What-If & GitHub Proof");
    expect(reply).toContain("ML simulator");
    expect(reply).toContain("GitHub audit");
    expect(reply).not.toContain("Project Blueprints");
  });

  it("tracks login-to-logout user activity and clears cleanly on logout", () => {
    clearSessionMonitor();
    startSessionMonitor({ userEmail: "student@test.com", userName: "Student", role: "Sir" });
    recordSlideVisit("overview", "01 Overview");
    recordSlideVisit("resume", "02 JD & Resume Lab");
    recordUserActivity("click", "Analyze Resume");
    const snap = getActivitySnapshot();
    expect(snap.visitedSlides).toEqual(["overview", "resume"]);
    expect(snap.recentActions.some((a) => a.includes("Analyze Resume"))).toBe(true);

    clearSessionMonitor();
    const afterLogout = getActivitySnapshot();
    expect(afterLogout.visitedSlides).toEqual([]);
    expect(afterLogout.recentActions).toEqual([]);
  });

  it("synchronizes slide switching and section spotlighting live as DAS speaks in PPT Presenter Mode", () => {
    presenterEngine.stop();
    expect(tryExecuteClientAutomationIntent("present the website")).toBe(true);

    presenterEngine.startPresentation(["overview", "resume", "interview"], 9000);
    expect(presenterEngine.getState()).toMatchObject({
      active: true,
      slideId: "overview",
      stepIndex: 1,
      totalSteps: 3,
    });

    const t1 = "Starting on Slide 01 Overview, here is your Target Company Placement Radar.";
    presenterEngine.syncFromSpokenText(t1);
    expect(presenterEngine.getState().sectionLabel).toContain("Company Placement Radar");

    // An out-of-order cue must not skip ahead to Slide 06 while Slide 02 is next.
    const prematureSlideSix = `${t1} Jumping directly to Slide 06 My Progress.`;
    presenterEngine.syncFromSpokenText(prematureSlideSix);
    expect(presenterEngine.getState()).toMatchObject({
      active: true,
      slideId: "overview",
      stepIndex: 1,
      totalSteps: 3,
    });

    const t2 = `${prematureSlideSix} Now moving to Slide 02 JD and Resume Lab, first check the ATS Resume Audit.`;
    presenterEngine.syncFromSpokenText(t2);
    expect(presenterEngine.getState()).toMatchObject({
      active: true,
      slideId: "resume",
      stepIndex: 2,
    });
    expect(presenterEngine.getState().sectionLabel).toContain("ATS Resume Audit");

    const t3 = `${t2} Next is Slide 03 Coding and Viva Arena where you can practice Company Mock Interview.`;
    presenterEngine.syncFromSpokenText(t3);
    expect(presenterEngine.getState()).toMatchObject({
      active: true,
      slideId: "interview",
      stepIndex: 3,
    });
    expect(presenterEngine.getState().sectionLabel).toContain("Mock Interview");

    presenterEngine.stop();
    expect(presenterEngine.getState().active).toBe(false);
  });

  it("does NOT switch slides or auto-enable presenter mode during casual capabilities speech", () => {
    presenterEngine.stop();
    expect(presenterEngine.getState().active).toBe(false);

    // Asking "what can you do?" speaks about Overview, ATS Resume, Coding Arena, What-If ML, Roadmap, Progress
    presenterEngine.syncFromSpokenText(
      "I am DAS. I can explain all 6 slides when you ask, audit your ATS Resume Audit, open Coding Arena, run What-If ML Sliders, review 6-Week Strategic Roadmap, and track My Progress Journey."
    );
    expect(presenterEngine.getState().active).toBe(false);
    expect(presenterEngine.getState().slideId).not.toBe("progress");

    // Explicitly switching Overview slide remains supported via client intent
    expect(tryExecuteClientAutomationIntent("switch to overview slide")).toBe(true);
  });

  it("keeps active Live WS tours alive across >5.5s gaps between section cues until speech completes", () => {
    const origWindow = (globalThis as any).window;
    const origCustomEvent = (globalThis as any).CustomEvent;
    (globalThis as any).CustomEvent = class {
      type: string;
      detail: any;
      constructor(type: string, init?: { detail?: any }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    vi.useFakeTimers();
    (globalThis as any).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      dispatchEvent: vi.fn(),
    };
    try {
      presenterEngine.stop();
      presenterEngine.startPresentation(["overview", "resume"], 9000);
      presenterEngine.syncFromSpokenText("Starting on Slide 01 Overview with Target Company Placement Radar.");
      expect(presenterEngine.getState().active).toBe(true);

      // Advance 6.5s (> previous 5.5s auto-end timeout) while narration is still ongoing
      vi.advanceTimersByTime(6500);
      expect(presenterEngine.getState().active).toBe(true);

      // Slide 02 cue arrives after long section gap and transitions cleanly
      presenterEngine.syncFromSpokenText(
        "Starting on Slide 01 Overview with Target Company Placement Radar. Moving now to Slide 02 JD and Resume Lab."
      );
      expect(presenterEngine.getState()).toMatchObject({
        active: true,
        slideId: "resume",
        stepIndex: 2,
      });

      // Only once speech ends does the post-speech timer wind down the tour cleanly
      presenterEngine.onSpeechEnded();
      vi.advanceTimersByTime(2200);
      expect(presenterEngine.getState().active).toBe(false);
    } finally {
      vi.useRealTimers();
      (globalThis as any).CustomEvent = origCustomEvent;
      if (origWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = origWindow;
      }
    }
  });
});
