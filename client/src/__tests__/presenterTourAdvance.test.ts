import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { presenterEngine } from "../agent/presenterEngine";
import { getOfflineSlideExplanation, WORKSPACE_SLIDE_ORDER } from "../agent/toolRunner";

type Dispatched = { type: string; detail?: any };

class FakeEvent {
  type: string;
  detail?: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

let dispatched: Dispatched[] = [];
let savedWindow: any;
let savedCustomEvent: any;

const narrations = () => dispatched.filter((e) => e.type === "das-presenter-narrate");

describe("guided tour advances slide by slide after each narration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    savedWindow = (globalThis as any).window;
    savedCustomEvent = (globalThis as any).CustomEvent;
    dispatched = [];
    (globalThis as any).CustomEvent = FakeEvent;
    (globalThis as any).window = {
      dispatchEvent: (e: Dispatched) => {
        dispatched.push(e);
        return true;
      },
      setTimeout: (fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id: any) => globalThis.clearTimeout(id),
      setInterval: (fn: () => void, ms?: number) => globalThis.setInterval(fn, ms),
      clearInterval: (id: any) => globalThis.clearInterval(id),
    };
    presenterEngine.stop();
  });

  afterEach(() => {
    presenterEngine.stop();
    vi.useRealTimers();
    if (savedWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = savedWindow;
    if (savedCustomEvent === undefined) delete (globalThis as any).CustomEvent;
    else (globalThis as any).CustomEvent = savedCustomEvent;
  });

  it("opens the next planned slide and requests its narration while slides remain", () => {
    presenterEngine.startPresentation(["overview", "resume", "interview"]);
    const token = presenterEngine.getTourToken();
    presenterEngine.onSpeechEnded();
    vi.advanceTimersByTime(1900);
    expect(presenterEngine.getState()).toMatchObject({ active: true, slideId: "resume", stepIndex: 2 });
    expect(narrations()).toHaveLength(1);
    expect(narrations()[0].detail).toEqual({ slideId: "resume", token });
    expect(presenterEngine.isTourCurrent(token)).toBe(true);

    presenterEngine.onSpeechEnded();
    vi.advanceTimersByTime(1900);
    expect(presenterEngine.getState()).toMatchObject({ active: true, slideId: "interview", stepIndex: 3 });
    expect(narrations().map((e) => e.detail.slideId)).toEqual(["resume", "interview"]);
  });

  it("ends the tour after the last slide's narration instead of looping", () => {
    presenterEngine.startPresentation(["overview", "resume"]);
    presenterEngine.onSpeechEnded();
    vi.advanceTimersByTime(1900);
    expect(presenterEngine.getState().slideId).toBe("resume");

    presenterEngine.onSpeechEnded();
    vi.advanceTimersByTime(1900);
    expect(presenterEngine.getState().active).toBe(false);
    expect(narrations()).toHaveLength(1);

    presenterEngine.onSpeechEnded();
    vi.advanceTimersByTime(5000);
    expect(narrations()).toHaveLength(1);
  });

  it("stop cancels a pending advance and invalidates queued narration", () => {
    presenterEngine.startPresentation(["overview", "resume", "interview"]);
    const token = presenterEngine.getTourToken();
    presenterEngine.onSpeechEnded();
    presenterEngine.stop();
    vi.advanceTimersByTime(5000);
    expect(presenterEngine.getState().active).toBe(false);
    expect(narrations()).toHaveLength(0);
    expect(presenterEngine.isTourCurrent(token)).toBe(false);
  });

  it("a restarted tour gets a fresh token so the old tour's narration is ignored", () => {
    presenterEngine.startPresentation(["overview", "resume"]);
    const first = presenterEngine.getTourToken();
    presenterEngine.startPresentation(["overview", "resume"]);
    expect(presenterEngine.isTourCurrent(first)).toBe(false);
    expect(presenterEngine.isTourCurrent(presenterEngine.getTourToken())).toBe(true);
  });

  it("local slide narration never jumps to the next planned slide; advanceOrEnd moves on", () => {
    // Slide 06's text says "roadmap", a Slide 05 cue: a progress -> analytics tour must not skip ahead.
    presenterEngine.startPresentation(["progress", "analytics"]);
    presenterEngine.startTimedNarration(getOfflineSlideExplanation("progress"), () => 1, {
      allowSlideSwitch: false,
    });
    vi.advanceTimersByTime(200);
    expect(presenterEngine.getState()).toMatchObject({ active: true, slideId: "progress" });
    expect(narrations()).toHaveLength(0);
    vi.advanceTimersByTime(2500);
    expect(presenterEngine.getState()).toMatchObject({ active: true, slideId: "analytics" });
    expect(narrations().map((e) => e.detail.slideId)).toEqual(["analytics"]);

    // Every local slide text keeps its slide whatever slide is planned next.
    for (const current of WORKSPACE_SLIDE_ORDER) {
      for (const next of WORKSPACE_SLIDE_ORDER) {
        if (next === current) continue;
        presenterEngine.startPresentation([current, next]);
        presenterEngine.syncFromSpokenText(getOfflineSlideExplanation(current), { allowSlideSwitch: false });
        expect(presenterEngine.getState().slideId).toBe(current);
      }
    }

    // Model narration keeps live slide sync: naming the next planned slide still opens it.
    presenterEngine.startPresentation(["progress", "analytics"]);
    presenterEngine.syncFromSpokenText("Next, the six-week roadmap.");
    expect(presenterEngine.getState().slideId).toBe("analytics");
  });

  it("offline voice tour requests narrate slide 01 locally instead of dispatching a model turn", () => {
    const layoutSrc = fs.readFileSync(path.resolve(__dirname, "../agent/AgentLayout.tsx"), "utf-8");
    expect(layoutSrc).toMatch(
      /if \(ranLocally && offlineTour\.active\) \{[\s\S]{0,400}narratePresenterSlideRef\.current\(offlineTour\.slideId, presenterEngine\.getTourToken\(\)\);\s*return;/
    );
    expect(layoutSrc).toMatch(/clientActionExecuted: true, clientActionResult: getRecentClientActionReply\(\)/);
    expect(layoutSrc).toMatch(/getOfflineSlideExplanation\(slideId\),[\s\S]{0,400}\{ localTourNarration: true \}/);
    expect(layoutSrc).toContain("allowSlideSwitch: !options?.localTourNarration");
  });

  it("HUD narrates each requested slide with the local slide text and lets router tours skip the model", () => {
    const layoutSrc = fs.readFileSync(path.resolve(__dirname, "../agent/AgentLayout.tsx"), "utf-8");
    expect(layoutSrc).toContain('window.addEventListener("das-presenter-narrate", onPresenterNarrate)');
    expect(layoutSrc).toContain("getOfflineSlideExplanation(slideId)");
    expect(layoutSrc).toMatch(/if \(clientRan && tourState\.active\) \{[\s\S]{0,400}narratePresenterSlide\(/);
  });
});

describe("judge FAQ prompt stays honest and in sync", () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const judgeFaqPy = fs.readFileSync(path.join(repoRoot, "backend/agent/judge_faq.py"), "utf-8").replace(/\r\n/g, "\n");
  const backendTemplate = /^JUDGE_FAQ_TEMPLATE = """([\s\S]*?)"""$/m.exec(judgeFaqPy)?.[1] ?? "";
  const backendFaq = backendTemplate.trim().replace("{ml_accuracy}", "87.8%");

  it("client Live prompts and the edge chat prompt carry the same FAQ as the backend", async () => {
    expect(backendTemplate).toContain("{ml_accuracy}");
    expect(judgeFaqPy).not.toMatch(/read_text|open\(/);
    expect(fs.existsSync(path.join(repoRoot, "backend/prompts/judge_faq.txt"))).toBe(false);
    const { JUDGE_FAQ_PROMPT } = await import("../agent/judgeFaq");
    expect(JUDGE_FAQ_PROMPT).toBe(backendFaq);
    const edgeChatSrc = fs.readFileSync(path.join(repoRoot, "api/edge-chat.js"), "utf-8");
    expect(edgeChatSrc).toContain(`const JUDGE_FAQ = ${JSON.stringify(backendFaq)};`);
    const srcRoot = path.resolve(__dirname, "..");
    for (const file of ["agent/agentSocket.ts", "agent/geminiLive.ts"]) {
      expect(fs.readFileSync(path.join(srcRoot, file), "utf-8")).toMatch(/\$\{getJudgeFaqPrompt\(\)\}/);
    }
  });

  it("states synthetic data and the validation method, never historical records", () => {
    expect(backendFaq).toContain("SYNTHETIC");
    expect(backendFaq).toContain("87.8% mean 5-fold stratified cross-validation accuracy");
    expect(backendFaq).toContain("NOT historical, real, or anonymized student records");
  });
});
