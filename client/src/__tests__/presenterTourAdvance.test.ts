import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { presenterEngine } from "../agent/presenterEngine";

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

  it("HUD narrates each requested slide with the local slide text and lets router tours skip the model", () => {
    const layoutSrc = fs.readFileSync(path.resolve(__dirname, "../agent/AgentLayout.tsx"), "utf-8");
    expect(layoutSrc).toContain('window.addEventListener("das-presenter-narrate", onPresenterNarrate)');
    expect(layoutSrc).toContain("getOfflineSlideExplanation(slideId)");
    expect(layoutSrc).toMatch(/if \(clientRan && tourState\.active\) \{[\s\S]{0,400}narratePresenterSlide\(/);
  });
});

describe("judge FAQ prompt stays honest and in sync", () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const backendFaq = fs
    .readFileSync(path.join(repoRoot, "backend/prompts/judge_faq.txt"), "utf-8")
    .trim()
    .replace("{ml_accuracy}", "87.8%");

  it("client Live prompts and the edge chat prompt carry the same FAQ as the backend", async () => {
    const { JUDGE_FAQ_PROMPT } = await import("../agent/judgeFaq");
    expect(JUDGE_FAQ_PROMPT).toBe(backendFaq);
    const edgeChatSrc = fs.readFileSync(path.join(repoRoot, "api/edge-chat.js"), "utf-8");
    expect(edgeChatSrc).toContain(`const JUDGE_FAQ = ${JSON.stringify(backendFaq)};`);
    const srcRoot = path.resolve(__dirname, "..");
    for (const file of ["agent/agentSocket.ts", "agent/geminiLive.ts"]) {
      expect(fs.readFileSync(path.join(srcRoot, file), "utf-8")).toMatch(/\$\{JUDGE_FAQ_PROMPT\}/);
    }
  });

  it("states synthetic data and the validation method, never historical records", () => {
    expect(backendFaq).toContain("SYNTHETIC");
    expect(backendFaq).toContain("87.8% mean 5-fold stratified cross-validation accuracy");
    expect(backendFaq).toContain("NOT historical, real, or anonymized student records");
  });
});
