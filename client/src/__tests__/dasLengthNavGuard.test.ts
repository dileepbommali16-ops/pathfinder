import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { extractRequestedSlides, isBriefSummaryRequest } from "../agent/toolRunner";
import {
  DAS_RECONNECTING_MESSAGE,
  getEarlierHudTurns,
  isNavigationRequest,
  isTransientHudStatus,
  type HudTurn,
  isSlideChangingToolCall,
  shouldBlockModelNavigation,
} from "../agent/transcriptUtils";

const agentDir = path.resolve(__dirname, "../agent");

describe("#1 brief website asks are summaries, not the 6-slide tour", () => {
  it.each([
    "explain this website in two lines",
    "explain pathfinder in 2 lines",
    "explain the whole website briefly",
    "give me a short summary of the entire app",
    "tl;dr of the whole website",
    "explain this website in one line",
  ])("does not start the tour for %s", (ask) => {
    expect(isBriefSummaryRequest(ask)).toBe(true);
    expect(extractRequestedSlides(ask)).toEqual([]);
  });

  it.each([
    "give me a tour",
    "walk me through all slides",
    "explain this whole website to me slide by slide",
    "give me a tour of the website",
    "explain all 6 slides briefly",
  ])("still starts the tour for %s", (ask) => {
    expect(extractRequestedSlides(ask)).toHaveLength(6);
  });

  it("keeps single-slide navigation even with a brevity word", () => {
    expect(extractRequestedSlides("explain slide 4 briefly")).toEqual(["projects"]);
  });
});

describe("#3 model navigation guard", () => {
  it("detects navigation intent in the latest user utterance", () => {
    expect(isNavigationRequest("open the resume lab")).toBe(true);
    expect(isNavigationRequest("go to slide 3")).toBe(true);
    expect(isNavigationRequest("take me to my progress")).toBe(true);
    expect(isNavigationRequest("next")).toBe(true);
    expect(isNavigationRequest("what is a linked list?")).toBe(false);
    expect(isNavigationRequest("explain this website in two lines")).toBe(false);
    expect(isNavigationRequest("")).toBe(false);
  });

  it("only treats slide-changing actions as guarded", () => {
    expect(isSlideChangingToolCall("control_website", { action: "guided_tour" })).toBe(true);
    expect(isSlideChangingToolCall("navigate_ui", { action: "navigate", route: "resume" })).toBe(true);
    expect(isSlideChangingToolCall("navigate_dashboard_tab", { tabName: "resume" })).toBe(true);
    expect(isSlideChangingToolCall("control_website", { action: "scroll", direction: "down" })).toBe(false);
    expect(isSlideChangingToolCall("control_website", { action: "click", selector: "Verify" })).toBe(false);
    expect(isSlideChangingToolCall("coding_studio_control", { action: "open" })).toBe(false);
  });

  it("blocks unrequested slide changes and allows requested ones", () => {
    expect(shouldBlockModelNavigation("control_website", { action: "guided_tour" }, "what is pathfinder?")).toBe(true);
    expect(shouldBlockModelNavigation("control_website", { action: "next_slide" }, "")).toBe(true);
    expect(shouldBlockModelNavigation("control_website", { action: "guided_tour" }, "give me a tour")).toBe(false);
    expect(shouldBlockModelNavigation("navigate_ui", { action: "navigate", route: "progress" }, "show my progress")).toBe(false);
    expect(shouldBlockModelNavigation("control_website", { action: "click", selector: "Run" }, "hello")).toBe(false);
  });

  it("is wired into both agentSocket tool paths", () => {
    const src = fs.readFileSync(path.join(agentDir, "agentSocket.ts"), "utf-8");
    expect(src).toContain("data.call_id && shouldBlockModelNavigation(data.name, args, this.lastUserUtterance)");
    expect(src).toContain("shouldBlockModelNavigation(fc.name, args, this.lastUserUtterance)");
  });
});

describe("#7 friendly reconnect message instead of raw server errors", () => {
  it("never shows raw server errors in the HUD", () => {
    const src = fs.readFileSync(path.join(agentDir, "agentSocket.ts"), "utf-8");
    expect(src).not.toContain("Server Error: ${data.message}");
    expect(src).toContain("this.savedOnTranscript?.(DAS_RECONNECTING_MESSAGE)");
    expect(DAS_RECONNECTING_MESSAGE).toBe("DAS is reconnecting, one moment…");
  });
});

describe("#4 HUD history", () => {
  it("returns earlier turns without the live You/DAS rows, capped at 6", () => {
    const history = [
      { role: "user" as const, content: "q1" },
      { role: "assistant" as const, content: "a1" },
      { role: "user" as const, content: "q2" },
      { role: "assistant" as const, content: "a2" },
      { role: "user" as const, content: "q3" },
    ];
    expect(getEarlierHudTurns(history, "q3", "a3").map((t) => t.content)).toEqual(["q1", "a1", "q2", "a2"]);
    const long = Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, content: `m${i}` }));
    expect(getEarlierHudTurns(long, "", "")).toHaveLength(6);
  });

  it("filters transient loading/status banners from earlier HUD history", () => {
    expect(isTransientHudStatus("Thinking & Executing...")).toBe(true);
    expect(isTransientHudStatus("Thinking & analyzing with DAS Coach...")).toBe(true);
    expect(isTransientHudStatus("Executing request...")).toBe(true);
    expect(isTransientHudStatus("Welcome to Pathfinder 2.0, Boss!")).toBe(false);

    const history: HudTurn[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hi Boss! What can I do for you?" },
      { role: "assistant", content: "Thinking & Executing..." },
      { role: "user", content: "Im new client first what i will do now ?" },
    ];
    expect(
      getEarlierHudTurns(history, "Im new client first what i will do now ?", "Welcome to Pathfinder 2.0!")
        .map((t) => t.content)
    ).toEqual(["hi", "Hi Boss! What can I do for you?"]);
  });

  it("SkillGapSection accepts both array and canonicalBenchmarks /api/data/skills payloads", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../components/dashboard/SkillGapSection.tsx"),
      "utf-8"
    );
    expect(src).toContain("Array.isArray(data)");
    expect(src).toContain("Array.isArray(data?.canonicalBenchmarks)");
  });
});
