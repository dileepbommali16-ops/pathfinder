import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  tryExecuteClientAutomationIntent,
  extractRequestedSlides,
  getRecentClientActionReply,
  runTool,
} from "../agent/toolRunner";
import { presenterEngine } from "../agent/presenterEngine";

type Listener = { type: string; detail?: any };

function makeFieldClass() {
  return class FakeField {
    private current = "";
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    disabled = false;
    focused = false;
    events: string[] = [];
    form: any = null;
    get value() {
      return this.current;
    }
    set value(v: string) {
      this.current = v;
    }
    dispatchEvent(e: { type: string }) {
      this.events.push(e.type);
      return true;
    }
    scrollIntoView() {
      return undefined;
    }
    focus() {
      this.focused = true;
    }
  };
}

const FakeInput = makeFieldClass();
const FakeTextArea = makeFieldClass();
const FakeButton = makeFieldClass();

class FakeEvent {
  type: string;
  detail?: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

const GLOBAL_KEYS = [
  "window",
  "document",
  "CustomEvent",
  "Event",
  "PointerEvent",
  "MouseEvent",
  "HTMLInputElement",
  "HTMLTextAreaElement",
] as const;

let saved: Record<string, any> = {};
let dom: Map<string, any>;
let dispatched: Listener[];

function installFakeBrowser() {
  saved = {};
  for (const k of GLOBAL_KEYS) saved[k] = (globalThis as any)[k];
  dom = new Map();
  dispatched = [];
  (globalThis as any).window = {
    dispatchEvent: (e: Listener) => {
      dispatched.push(e);
      return true;
    },
    setTimeout: (fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: any) => globalThis.clearTimeout(id),
  };
  (globalThis as any).document = {
    querySelector: (sel: string) => dom.get(sel) ?? null,
    getElementById: (id: string) => dom.get(`#${id}`) ?? null,
  };
  for (const k of ["CustomEvent", "Event", "PointerEvent", "MouseEvent"]) {
    (globalThis as any)[k] = FakeEvent;
  }
  (globalThis as any).HTMLInputElement = FakeInput;
  (globalThis as any).HTMLTextAreaElement = FakeTextArea;
}

function restoreGlobals() {
  for (const k of GLOBAL_KEYS) {
    if (saved[k] === undefined) delete (globalThis as any)[k];
    else (globalThis as any)[k] = saved[k];
  }
}

const eventsOf = (type: string) => dispatched.filter((e) => e.type === type);

describe("DAS agent control fixes (guest QA)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installFakeBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreGlobals();
    presenterEngine.stop();
  });

  it("routes whole-website / slide-by-slide tour phrasing to the 6-slide guided tour", () => {
    const ask = "Explain this whole website to me slide by slide, give me a tour";
    expect(extractRequestedSlides(ask)).toHaveLength(6);
    expect(extractRequestedSlides("give me a tour")).toHaveLength(6);
    expect(extractRequestedSlides("walk me through the website")).toHaveLength(6);
    expect(extractRequestedSlides("walk me through the resume lab")).toEqual([]);
    expect(tryExecuteClientAutomationIntent(ask)).toBe(true);
    const tour = eventsOf("das-guided-tour")[0];
    expect(tour?.detail?.slides).toEqual(["overview", "resume", "interview", "projects", "analytics", "progress"]);
  });

  it("advances a live presentation on short slide names, in plan order only", () => {
    presenterEngine.startPresentation(["overview", "resume", "interview", "projects", "analytics", "progress"]);
    let said = "Here is your readiness overview.";
    presenterEngine.syncFromSpokenText(said);
    said += " The roadmap matters later. Now this moves to your Resume Lab.";
    presenterEngine.syncFromSpokenText(said);
    expect(presenterEngine.getState().slideId).toBe("resume");
    said += " Next, the Coding Arena lets you practice.";
    presenterEngine.syncFromSpokenText(said);
    expect(presenterEngine.getState().slideId).toBe("interview");
    said += " Then the What-If simulator shows the impact.";
    presenterEngine.syncFromSpokenText(said);
    expect(presenterEngine.getState()).toMatchObject({ slideId: "projects", stepIndex: 4 });
    presenterEngine.stop();
    expect(presenterEngine.getState().active).toBe(false);
  });

  it("opens the Company & Project Defense sub-tab of the interview slide", () => {
    expect(tryExecuteClientAutomationIntent("Open Company and Project Defense")).toBe(true);
    expect(eventsOf("das-navigate").at(-1)?.detail).toEqual({ tab: "mock-interview" });
    expect(tryExecuteClientAutomationIntent("open project defense")).toBe(true);
    expect(eventsOf("das-navigate").at(-1)?.detail).toEqual({ tab: "defense" });
    expect(tryExecuteClientAutomationIntent("open mock interview workspace")).toBe(true);
    expect(eventsOf("das-navigate").at(-1)?.detail).toEqual({ tab: "mock-interview" });
  });

  it("resolves 'profile settings' to Profile & Settings instead of falling back to Overview", () => {
    const res = runTool("navigate_dashboard_tab", { tabName: "profile settings" });
    expect(res.ok).toBe(true);
    const nav = eventsOf("pathfinder:agent-action").at(-1);
    expect(nav?.detail?.args).toMatchObject({ tabName: "profile-settings", canonicalTab: "profile" });
    expect(tryExecuteClientAutomationIntent("Open profile settings")).toBe(true);
    expect(eventsOf("pathfinder:agent-action").at(-1)?.detail?.args?.canonicalTab).toBe("profile");
  });

  it("'show me how you would improve my chances' opens the What-If simulator", () => {
    expect(tryExecuteClientAutomationIntent("Show me how you would improve my chances for Amazon")).toBe(true);
    expect(eventsOf("pathfinder:agent-action").at(-1)?.detail?.args?.canonicalTab).toBe("projects");
    expect(getRecentClientActionReply()).toContain("What-If");
    const projectNavs = () =>
      eventsOf("pathfinder:agent-action").filter((e) => e.detail?.args?.canonicalTab === "projects").length;
    const before = projectNavs();
    tryExecuteClientAutomationIntent("show me how to improve my resume");
    expect(projectNavs()).toBe(before);
  });

  it("'improve my chances' skips explicit non-placement subjects but keeps placement requests", () => {
    const projectNavs = () =>
      eventsOf("pathfinder:agent-action").filter((e) => e.detail?.args?.canonicalTab === "projects").length;
    const start = projectNavs();
    for (const query of [
      "Show me how to improve my chances at poker",
      "show me how to improve my odds of winning the lottery",
      "show me how you would improve my chances in this game",
    ]) {
      expect(tryExecuteClientAutomationIntent(query)).toBe(false);
    }
    expect(projectNavs()).toBe(start);

    expect(tryExecuteClientAutomationIntent("Show me how to improve my chances")).toBe(true);
    expect(tryExecuteClientAutomationIntent("show me how to improve my placement chances at Google")).toBe(true);
    expect(tryExecuteClientAutomationIntent("show me how to improve my chances of getting a job at a gaming company")).toBe(true);
    expect(projectNavs()).toBe(start + 3);
    expect(getRecentClientActionReply()).toContain("What-If");
  });

  it("analyze my resume asks for a paste when empty and clicks Generate when text exists", () => {
    const textArea = new FakeTextArea();
    const button = new FakeButton();
    button.disabled = true;
    dom.set("#resume-raw-text-input", textArea);
    dom.set('[data-agent-id="analyze-resume-btn"]', button);

    expect(tryExecuteClientAutomationIntent("Analyze my resume")).toBe(true);
    vi.runAllTimers();
    expect(textArea.focused).toBe(true);
    expect(button.events).not.toContain("click");
    expect(getRecentClientActionReply()).toMatch(/paste your resume/i);

    textArea.value = "Python, SQL, FastAPI projects";
    button.disabled = false;
    expect(tryExecuteClientAutomationIntent("analyze my resume")).toBe(true);
    vi.runAllTimers();
    expect(button.events).toContain("click");
    expect(getRecentClientActionReply()).toMatch(/ATS resume analysis/i);
  });

  it("verify github <username> fills the GitHub Proof input and presses Verify after render", () => {
    const input = new FakeInput();
    const submit = new FakeButton();
    input.form = { querySelector: () => submit };

    expect(tryExecuteClientAutomationIntent("Verify GitHub octocat")).toBe(true);
    dom.set("#github-proof-username", input); // tab renders after navigation
    vi.runAllTimers();
    expect(input.value).toBe("octocat");
    expect(input.events).toEqual(expect.arrayContaining(["input", "change"]));
    expect(submit.events).toContain("click");
    expect(eventsOf("pathfinder:agent-action").at(-1)?.detail?.args?.canonicalTab).toBe("projects");
    expect(tryExecuteClientAutomationIntent("verify github proof")).toBe(false);
  });

  it("sets the What-If slider (not the saved profile) when the simulator is requested or visible", () => {
    const slider = new FakeInput();
    dom.set("#whatif-slider-cgpa", slider);
    expect(tryExecuteClientAutomationIntent("Show me What-If simulator and set CGPA to 9")).toBe(true);
    vi.runAllTimers();
    expect(slider.value).toBe("9");
    expect(slider.events).toContain("input");
    expect(eventsOf("das-update-profile")).toHaveLength(0);

    const toolRes = runTool("update_student_profile", { field: "cgpa", value: "9.2" });
    vi.runAllTimers();
    expect(toolRes).toMatchObject({ status: "simulated", savedProfileChanged: false });
    expect(slider.value).toBe("9.2");
    expect(eventsOf("das-update-profile")).toHaveLength(0);

    dom.delete("#whatif-slider-cgpa");
    expect(tryExecuteClientAutomationIntent("set my cgpa to 8.9")).toBe(true);
    expect(eventsOf("das-update-profile").at(-1)?.detail).toEqual({ field: "cgpa", value: 8.9 });
  });

  it("keeps a friendly local confirmation for client actions instead of raw socket errors", () => {
    expect(tryExecuteClientAutomationIntent("open one page resume")).toBe(true);
    expect(getRecentClientActionReply()).toMatch(/one-page ATS resume/i);

    const srcRoot = path.resolve(__dirname, "..");
    const socketSrc = fs.readFileSync(path.join(srcRoot, "agent/agentSocket.ts"), "utf-8");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    expect(socketSrc).not.toContain("`Connection: ${e.reason}`");
    expect(socketSrc).toContain("getRecentClientActionReply()");
    // Bottom DAS HUD sits above the one-page resume modal (z-[120]).
    expect(layoutSrc).toMatch(/id="das-bottom-hud"[\s\S]{0,200}z-\[130\]/);
  });

  it("greets a known guest without asking for a name and renders a 2D face without WebGL", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const avatarSrc = fs.readFileSync(path.join(srcRoot, "agent/Avatar3D.tsx"), "utf-8");
    expect(fs.readFileSync(path.join(srcRoot, "agent/replyHelpers.ts"), "utf-8")).toContain("isPlaceholderCandidateName(storedName)");
    expect(fs.readFileSync(path.join(srcRoot, "agent/replyHelpers.ts"), "utf-8")).toContain('"Hi! What can I do for you?"');
    expect(avatarSrc).toContain("fallback={<Avatar2DFallback");
    expect(avatarSrc).not.toContain("h-3 w-3 animate-pulse rounded-full");
  });
});
