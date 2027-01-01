import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  hasSkillAnalytics,
  SkillDataPlaceholder,
  SkillIntelligence,
} from "../components/dashboard/SkillIntelligence";

describe("SkillIntelligence data availability", () => {
  it("shows a skeleton instead of fallback metrics while loading", () => {
    const markup = renderToStaticMarkup(
      React.createElement(SkillIntelligence, {
        apiBase: "",
        selectedYear: 2026,
        selectedBranch: "",
        onAskCoach: () => undefined,
        onNavigateTab: () => undefined,
      })
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("Loading skill data");
    expect(markup).not.toContain("50.9");
    expect(markup).not.toContain("Python");
    expect(markup).not.toContain("SQL");
  });

  it("treats missing or empty analytics as unavailable and renders Retry", () => {
    expect(hasSkillAnalytics(null)).toBe(false);
    expect(hasSkillAnalytics({ skillAnalytics: [] })).toBe(false);
    expect(hasSkillAnalytics({ skillAnalytics: [{ skill: "Python" }] })).toBe(true);

    const markup = renderToStaticMarkup(
      React.createElement(SkillDataPlaceholder, {
        state: "unavailable",
        onRetry: () => undefined,
      })
    );
    expect(markup).toContain("Data unavailable");
    expect(markup).toContain(">Retry</button>");
  });
});
