import { DEMO_GUEST_PROFILE, StudentProfileState, isProfileUnconfigured } from "@/types/profile";

export const PREDICTION_PENDING_LABEL = "Calculating ML score...";
export const PREDICTION_WAKING_LABEL = "ML server waking up";
export const DEMO_SAMPLE_LOADING_LABEL = "Sample profile, live model loading";

export interface PredictionView {
  chance: number | null;
  label: string;
  tone: "strong" | "steady" | "focus";
  strengths: string[];
  priorities: string[];
  breakdown: Record<string, number>;
}

// Shown for the demo profile until the first live result: no number (chance null)
// so the score never flickers from a canned value to the real one.
export const DEMO_SAMPLE_PREDICTION: PredictionView = {
  chance: null,
  label: DEMO_SAMPLE_LOADING_LABEL,
  tone: "steady",
  strengths: [
    "Clears Standard Campus Cutoffs (CGPA 8.1/10 for Tier-2 & most product drives)",
    "Clean Backlog Status (0 Active Backlogs)",
    "Baseline Industry Exposure (1 internship recorded)",
  ],
  priorities: [
    "CGPA 8.1 is borderline for strict 8.0+ Dream/Tier-1 shortlists — offset this with verified GitHub repos and DSA proof.",
    "Deepen production impact from your internship with measurable latency/scale metrics in STAR & ATS bullets.",
    "Unverified High Coding Claim (8.0/10): Link a live LeetCode/CodeChef profile and prove problem volume under timed conditions.",
    "Missing GitHub Profile Link — Senior Hiring Managers audit live commits, tests, and README quality before interviews.",
    "Upload and audit your PDF resume in Slide 02 (JD & Resume Lab — ATS Resume Studio) to verify keyword coverage & project rigor.",
  ],
  breakdown: {},
};

// Last live /api/predict result for this browser session, keyed by profile email,
// so remounts and failed refetches show the real last value instead of a placeholder.
export const LIVE_PREDICTION_KEY = "pathfinder_last_live_prediction";

export function readCachedLivePrediction(email: string | undefined): PredictionView | null {
  try {
    const raw = window.sessionStorage.getItem(LIVE_PREDICTION_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const rec = data as { email?: unknown; prediction?: unknown };
    if (rec.email !== (email || "").toLowerCase()) return null;
    const pred = rec.prediction as Partial<PredictionView> | undefined;
    if (!pred || typeof pred.chance !== "number" || !Number.isFinite(pred.chance)) return null;
    const isStringArray = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every((item) => typeof item === "string");
    const isNumberRecord = (value: unknown): value is Record<string, number> =>
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.values(value as Record<string, unknown>).every(
        (val) => typeof val === "number" && Number.isFinite(val)
      );
    if (
      !isStringArray(pred.strengths) ||
      !isStringArray(pred.priorities) ||
      !isNumberRecord(pred.breakdown)
    ) {
      return null;
    }
    return {
      chance: pred.chance,
      label: typeof pred.label === "string" ? pred.label : "",
      tone: pred.tone === "strong" || pred.tone === "steady" || pred.tone === "focus" ? pred.tone : "focus",
      strengths: pred.strengths,
      priorities: pred.priorities,
      breakdown: pred.breakdown,
    };
  } catch {
    return null;
  }
}

export function writeCachedLivePrediction(email: string | undefined, prediction: PredictionView): void {
  try {
    window.sessionStorage.setItem(
      LIVE_PREDICTION_KEY,
      JSON.stringify({ email: (email || "").toLowerCase(), prediction })
    );
  } catch {
    // Storage unavailable: caching is best-effort.
  }
}


// Remembers that the saved profile started as the demo sample, so the banner
// survives a reload even after the student edits a few sample fields.
export const DEMO_FLAG_KEY = "pathfinder_profile_is_sample";

// Guest-mode edits live under their own key that logout does not clear, so
// re-entering guest mode restores them instead of resetting to the sample.
export const GUEST_EMAIL = "guest@pathfinder.ai";
export const GUEST_DRAFT_KEY = "pathfinder_guest_profile_draft";

export function readGuestDraft(): { profile: Record<string, unknown>; isDemo: boolean } | null {
  try {
    const raw = localStorage.getItem(GUEST_DRAFT_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const rec = data as { profile?: unknown; isDemo?: unknown };
    if (typeof rec.profile !== "object" || rec.profile === null) return null;
    const draft = rec.profile as Record<string, unknown>;
    if (!draft.branch) return null;
    return { profile: draft, isDemo: rec.isDemo === true };
  } catch {
    return null;
  }
}

export function isDemoSampleProfile(p: StudentProfileState | null | undefined): boolean {
  if (!p) return false;
  return (
    (p.email || "").toLowerCase() === "guest@pathfinder.ai" &&
    !isProfileUnconfigured(p) &&
    Number(p.cgpa) === DEMO_GUEST_PROFILE.cgpa &&
    p.branch === DEMO_GUEST_PROFILE.branch &&
    Number(p.backlogs) === DEMO_GUEST_PROFILE.backlogs &&
    Number(p.internships) === DEMO_GUEST_PROFILE.internships &&
    Number(p.coding) === DEMO_GUEST_PROFILE.coding &&
    Number(p.communication) === DEMO_GUEST_PROFILE.communication
  );
}
