import { describe, expect, it } from "vitest";
import { buildDirectScreenContextParts } from "@/agent/screenContext";

describe("buildDirectScreenContextParts", () => {
  it("includes the dashboard readiness score published as readinessChance", () => {
    const parts = buildDirectScreenContextParts({
      activeTab: "overview",
      readinessChance: 67.3,
      userName: "Guest Student",
      cgpa: 8.1,
      branch: "CSE",
    });
    expect(parts).toContain("readiness=67.3%");
    expect(parts).toContain("slide=overview");
    expect(parts).toContain("cgpa=8.1");
  });

  it("still accepts the legacy placementProbability key", () => {
    expect(buildDirectScreenContextParts({ placementProbability: 55 })).toContain("readiness=55%");
  });

  it("returns nothing for empty context", () => {
    expect(buildDirectScreenContextParts(null)).toEqual([]);
  });
});
