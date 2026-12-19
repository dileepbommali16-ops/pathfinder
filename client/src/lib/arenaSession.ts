// client/src/lib/arenaSession.ts
// Pure helpers for the Slide 03 Coding Arena: starter/blank detection and
// sessionStorage persistence so switching slides does not wipe the candidate's work.

export const ARENA_STORAGE_PREFIX = "pathfinder_arena_";
const ACTIVE_KEY = `${ARENA_STORAGE_PREFIX}active`;

// Languages where `#` starts a line comment. C/C++/C# use `#` for preprocessor
// directives (#include, #define), so those lines are real code and must be kept.
const HASH_COMMENT_LANGUAGES = new Set(["python", "php"]);

export function stripCodeForCheck(src: string, language = "python"): string {
  let out = src || "";
  if (HASH_COMMENT_LANGUAGES.has(language)) {
    out = out.replace(/#[^\r\n]*/g, "");
  }
  return out
    .replace(/\/\/[^\r\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, "");
}

/**
 * True only when there is nothing to run: the editor is empty (or comments only),
 * or it still holds the challenge's own TODO stub. The generic per-language
 * "Hello Pathfinder" starter is a valid program and is allowed to run.
 */
export function isStarterOrBlank(candidate: string, challengeStarter: string, language = "python"): boolean {
  const cNorm = stripCodeForCheck(candidate, language);
  if (!cNorm) return true;
  if (challengeStarter && cNorm === stripCodeForCheck(challengeStarter, language)) return true;
  return false;
}

export interface ArenaVerdict {
  overallScore: number;
  codeScore: number;
  vivaScore: number;
  decision: string;
  verdictText: string;
  codeFeedback: string;
  vivaFeedback: string;
  matchedKeywords: string[];
  missingKeywords: string[];
}

export type ArenaRunStatus = "idle" | "empty" | "error" | "wrong_output" | "passed";

export interface ArenaChallengeSnapshot {
  language: string;
  code: string;
  explanation: string;
  compilerOutput: string;
  runStatus: ArenaRunStatus;
  verdict: ArenaVerdict | null;
}

export interface ArenaActiveSnapshot<TChallenge> {
  selectedId: string;
  /** Generated / custom challenges that are not part of the built-in list. */
  extraChallenges: TChallenge[];
  solvedIds: string[];
  appliedCustomId?: string;
}

function getStorage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  const store = getStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  const store = getStorage();
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage disabled: persistence is best-effort.
  }
}

const RUN_STATUSES: ArenaRunStatus[] = ["idle", "empty", "error", "wrong_output", "passed"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function loadChallengeSnapshot(challengeId: string): ArenaChallengeSnapshot | null {
  const data = readJson(`${ARENA_STORAGE_PREFIX}${challengeId}`);
  if (!isRecord(data) || typeof data.code !== "string" || typeof data.language !== "string") return null;
  const status = RUN_STATUSES.includes(data.runStatus as ArenaRunStatus) ? (data.runStatus as ArenaRunStatus) : "idle";
  return {
    language: data.language,
    code: data.code,
    explanation: typeof data.explanation === "string" ? data.explanation : "",
    compilerOutput: typeof data.compilerOutput === "string" ? data.compilerOutput : "",
    runStatus: status,
    verdict: isRecord(data.verdict) ? (data.verdict as unknown as ArenaVerdict) : null,
  };
}

export function saveChallengeSnapshot(challengeId: string, snapshot: ArenaChallengeSnapshot): void {
  writeJson(`${ARENA_STORAGE_PREFIX}${challengeId}`, snapshot);
}

export function loadActiveSnapshot<TChallenge extends { id: string }>(): ArenaActiveSnapshot<TChallenge> | null {
  const data = readJson(ACTIVE_KEY);
  if (!isRecord(data) || typeof data.selectedId !== "string") return null;
  const extras = Array.isArray(data.extraChallenges)
    ? (data.extraChallenges.filter((c) => isRecord(c) && typeof c.id === "string") as TChallenge[])
    : [];
  const solved = Array.isArray(data.solvedIds) ? data.solvedIds.filter((s): s is string => typeof s === "string") : [];
  return {
    selectedId: data.selectedId,
    extraChallenges: extras,
    solvedIds: solved,
    appliedCustomId: typeof data.appliedCustomId === "string" ? data.appliedCustomId : undefined,
  };
}

export function saveActiveSnapshot<TChallenge>(snapshot: ArenaActiveSnapshot<TChallenge>): void {
  writeJson(ACTIVE_KEY, snapshot);
}

/** Stable id for a custom challenge so a remount does not treat it as new. */
export function customChallengeId(company: string, question: string): string {
  const text = `${company}|${question}`;
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (Math.imul(hash, 31) + (text.codePointAt(i) ?? 0)) | 0;
  }
  return `custom-${(hash >>> 0).toString(36)}`;
}
