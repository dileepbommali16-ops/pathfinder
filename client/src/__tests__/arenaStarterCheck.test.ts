import { describe, expect, it } from "vitest";
import { isStarterOrBlank, stripCodeForCheck, customChallengeId } from "@/lib/arenaSession";
import { getLanguageSpec } from "@/agent/codingStudioController";

const PY_STUB =
  'def first_occurrence(arr, target):\n    # TODO: write your binary search solution here\n    pass\n\nprint("First index of 20:", first_occurrence([10, 20, 20, 20, 30, 40], 20))';

describe("arena starter / blank check", () => {
  it("allows running the default C++ Hello World starter", () => {
    expect(isStarterOrBlank(getLanguageSpec("cpp").starter, "", "cpp")).toBe(false);
  });

  it("allows running the default C starter and other generic starters", () => {
    for (const lang of ["c", "java", "javascript", "go", "rust"]) {
      expect(isStarterOrBlank(getLanguageSpec(lang).starter, "", lang)).toBe(false);
    }
  });

  it("keeps #include lines for C/C++ but strips # comments for Python", () => {
    expect(stripCodeForCheck("#include <iostream>\n", "cpp")).toBe("#include<iostream>");
    expect(stripCodeForCheck("# just a comment\n", "python")).toBe("");
  });

  it("blocks empty or comment-only code", () => {
    expect(isStarterOrBlank("   \n\t", "", "cpp")).toBe(true);
    expect(isStarterOrBlank("// nothing yet\n/* later */", "", "cpp")).toBe(true);
    expect(isStarterOrBlank("# todo\n", "", "python")).toBe(true);
  });

  it("blocks the untouched challenge TODO stub but not an edited one", () => {
    expect(isStarterOrBlank(PY_STUB, PY_STUB, "python")).toBe(true);
    expect(isStarterOrBlank(PY_STUB.replace("pass", "return 1"), PY_STUB, "python")).toBe(false);
  });

  it("gives custom challenges a stable id", () => {
    expect(customChallengeId("Amazon", "Q1")).toBe(customChallengeId("Amazon", "Q1"));
    expect(customChallengeId("Amazon", "Q1")).not.toBe(customChallengeId("Amazon", "Q2"));
  });
});
