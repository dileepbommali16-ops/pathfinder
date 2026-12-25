// client/src/agent/toolRunner.ts
import { logDebug } from "@/lib/log";
import { codingStudioController, normalizeLanguage } from "./codingStudioController";

export const ToolSchemaType = {
  OBJECT: "OBJECT",
  STRING: "STRING",
  NUMBER: "NUMBER",
  BOOLEAN: "BOOLEAN",
} as const;

type ToolSchemaTypeValue = (typeof ToolSchemaType)[keyof typeof ToolSchemaType];

interface ToolSchemaProperty {
  type: ToolSchemaTypeValue;
  description?: string;
}

export interface FunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: ToolSchemaTypeValue;
    properties: Record<string, ToolSchemaProperty>;
    required?: string[];
  };
}
import {
  DEFAULT_PROJECT_CATALOG,
  findBestMatchingBlueprint,
  buildProjectExecutionSteps,
} from "@/data/projectCatalog";

export type VoicePipelineStage = "idle" | "listening" | "thinking" | "speaking" | "interrupted";

export interface ToolCallPayload {
  id?: string;
  name: string;
  args?: Record<string, any>;
  arguments?: Record<string, any>;
}

/* ------------------------------------------------------------------ */
/* DOM Helpers (Click, Type, Scroll, Read Page)                        */
/* ------------------------------------------------------------------ */
const CLICKABLE =
  'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="option"], [role="slider"], [data-das], [data-agent-id], input, textarea, select, summary, [onclick]';

const norm = (s?: string | null) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();

function isVisible(el: HTMLElement): boolean {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  if (el.closest("[data-das-ignore]")) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const st = getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none";
}

function labelOf(el: HTMLElement): string {
  const f = el as HTMLInputElement;
  let associatedLabel = "";
  if (el.id && typeof document !== "undefined") {
    try {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null;
      associatedLabel = (lbl?.innerText || "").trim();
    } catch (err) { logDebug("toolRunner", err); }
  }
  return (
    el.getAttribute("data-das") ||
    el.getAttribute("data-agent-id") ||
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    associatedLabel ||
    (el.innerText || "").trim().slice(0, 60) ||
    f.placeholder ||
    f.name ||
    ""
  ).trim();
}

function allClickables(): HTMLElement[] {
  if (typeof document === "undefined") return [];
  return Array.from(document.querySelectorAll<HTMLElement>(CLICKABLE)).filter(isVisible);
}

function emitCustomEvent(name: string, detail?: Record<string, any>) {
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
    window.dispatchEvent(new CustomEvent(name, detail ? { detail } : undefined));
  }
}

function findByLabel(label: string, pool?: HTMLElement[]): HTMLElement | null {
  const q = norm(label);
  if (!q) return null;
  let best: HTMLElement | null = null;
  let bestScore = 0;
  for (const el of pool || allClickables()) {
    const l = norm(labelOf(el));
    let score = 0;
    if (l === q) score = 3;
    else if (l.startsWith(q)) score = 2;
    else if (l && (l.includes(q) || (l.length >= 3 && q.includes(l)))) score = 1;
    if (score > bestScore) {
      best = el;
      bestScore = score;
    }
  }
  return best;
}

const flashTimers = new WeakMap<HTMLElement, number>();

function flash(el: HTMLElement) {
  if (el.dataset.dasOrigOutline === undefined) {
    el.dataset.dasOrigOutline = el.style.outline || "";
  }
  const existingTimer = flashTimers.get(el);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }
  el.style.outline = "3px solid #FD0053";
  const tid = window.setTimeout(() => {
    const orig = el.dataset.dasOrigOutline ?? "";
    delete el.dataset.dasOrigOutline;
    flashTimers.delete(el);
    el.style.outline = orig;
  }, 900);
  flashTimers.set(el, tid);
}

function realClick(el: HTMLElement) {
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  flash(el);
  const o = { bubbles: true, cancelable: true, view: window };
  el.dispatchEvent(new PointerEvent("pointerdown", o));
  el.dispatchEvent(new MouseEvent("mousedown", o));
  el.focus?.();
  el.dispatchEvent(new PointerEvent("pointerup", o));
  el.dispatchEvent(new MouseEvent("mouseup", o));
  el.dispatchEvent(new MouseEvent("click", o));
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

const TAB_ALIASES: Record<string, string[]> = {
  overview: ["01 overview", "overview", "dashboard", "home", "readiness", "summary", "action center", "command hub", "next actions"],
  skills: ["01 overview", "overview", "skills", "skill gap", "sprint"],
  projects: ["04 what-if & github proof", "what-if & github proof", "what-if", "what if", "github proof", "github", "simulator", "projects", "project", "blueprints", "capstone"],
  analytics: ["05 dataset & roadmap", "dataset & roadmap", "dataset", "cohort & roadmap", "analytics", "cohort analytics", "cohort", "roadmap", "6-week roadmap", "statistics", "benchmarks", "972"],
  resume: ["02 jd & resume lab", "jd & resume lab", "jd & resume tailor", "jd tailor", "jd matcher", "jd", "resume", "ats resume studio", "resume studio", "ats", "cv"],
  branches: ["branches", "branches and courses", "department", "courses"],
  defense: ["03 coding & viva arena", "coding & viva arena", "live coding & viva arena", "interview & defense", "project defense", "defense", "viva"],
  progress: ["06 my progress", "my progress", "progress", "progress journey", "my progress journey", "journey", "score history", "timeline", "readiness trend"],
  profile: ["profile & settings", "profile", "settings", "candidate profile", "profile / settings"],
  interview: ["03 coding & viva arena", "coding & viva arena", "live coding & viva arena", "live coding", "coding arena", "viva arena", "interview & defense", "mock interview", "interview", "viva interview", "live interview"],
  action: ["01 overview", "action", "action center", "ai action center", "command hub", "next actions"],
  roles: ["01 overview", "roles", "target role", "company radar", "companies"],
  missions: ["05 dataset & roadmap", "cohort & roadmap", "missions", "30-day mission", "mission tracker"],
  roadmap: ["05 dataset & roadmap", "cohort & roadmap", "roadmap", "6-week roadmap", "sprint"],
  "skill-gap": ["01 overview", "skill gap", "skills"],
  "what-if": ["04 what-if & github proof", "what-if", "what if", "simulator"],
  cohort: ["05 dataset & roadmap", "cohort & roadmap", "cohort", "analytics"],
};

const CANONICAL_TAB_MAP: Record<string, string> = {
  overview: "overview",
  dashboard: "overview",
  home: "overview",
  action: "overview",
  skills: "overview",
  "skill-gap": "overview",
  roles: "overview",
  resume: "resume",
  "jd-tailor": "resume",
  "jd-matcher": "resume",
  "resume-studio": "resume",
  jd: "resume",
  ats: "resume",
  interview: "interview",
  defense: "interview",
  viva: "interview",
  "coding-arena": "interview",
  "live-coding": "interview",
  "mock-interview": "interview",
  projects: "projects",
  blueprints: "projects",
  "what-if": "projects",
  "github-proof": "projects",
  analytics: "analytics",
  dataset: "analytics",
  cohort: "analytics",
  roadmap: "analytics",
  missions: "analytics",
  progress: "progress",
  "my-progress": "progress",
  journey: "progress",
  profile: "profile",
  settings: "profile",
  "profile-settings": "profile",
  "profile-and-settings": "profile",
  "profile-&-settings": "profile",
  "project-defense": "interview",
  branches: "branches",
};

export const WORKSPACE_SLIDE_ORDER = [
  "overview",
  "resume",
  "interview",
  "projects",
  "analytics",
  "progress",
] as const;

const OFFLINE_SLIDE_EXPLANATIONS: Record<(typeof WORKSPACE_SLIDE_ORDER)[number], string> = {
  overview:
    "Slide 01 — Overview: See your hybrid placement-readiness score, five-axis skill gaps, and target-company radar.\nUse it to identify the weakest metric and compare your profile with hiring targets.",
  resume:
    "Slide 02 — JD & Resume Lab: Scan a resume for ATS issues, compare it with a job description, and find missing keywords.\nUse the X-Y-Z bullet tailor and one-page PDF export to make your application more relevant to the role.",
  interview:
    "Slide 03 — Coding & Viva Arena: Practice in the 11-language compiler, solve coding problems, and defend complexity decisions in a viva.\nIt also provides company-style mock interviews and STAR project-defense practice.",
  projects:
    "Slide 04 — What-If & GitHub Proof: Adjust profile inputs in the ML simulator to see how CGPA, DSA, internships, projects, and backlogs affect the estimate.\nThe GitHub audit checks public repository and commit evidence against claimed skills, with a proof-report export.",
  analytics:
    "Slide 05 — Dataset & Roadmap: Explore the 972-record synthetic placement benchmarks and compare outcomes by year, branch, and skill domain.\nFollow the six-week roadmap to turn those insights into measurable weekly preparation tasks.",
  progress:
    "Slide 06 — My Progress: Track your readiness trend and recorded activity across the placement-preparation workspace.\nThe page brings together earned ATS, coding, interview, and roadmap progress so you can see what has actually improved.",
};

export function getOfflineSlideExplanation(slideId: string): string {
  if (!(WORKSPACE_SLIDE_ORDER as readonly string[]).includes(slideId)) {
    return "I can explain slides 01 to 06. Tell me which numbered slide you want to open.";
  }
  return OFFLINE_SLIDE_EXPLANATIONS[slideId as (typeof WORKSPACE_SLIDE_ORDER)[number]];
}

const SLIDE_WORD_TO_NUM: Record<string, string> = {
  one: "1",
  first: "1",
  "1st": "1",
  "01": "1",
  two: "2",
  second: "2",
  "2nd": "2",
  "02": "2",
  three: "3",
  third: "3",
  "3rd": "3",
  "03": "3",
  four: "4",
  fourth: "4",
  "4th": "4",
  "04": "4",
  five: "5",
  fifth: "5",
  "5th": "5",
  "05": "5",
  six: "6",
  sixth: "6",
  "6th": "6",
  "06": "6",
};

const FULL_TOUR_PATTERNS = [
  /\ball (?:the )?(?:(?:6|six) )?slides?\b/,
  /\b(?:every|each) slide\b/,
  /\bexplain everything\b/,
  /\b(?:one|on) by one\b/,
  /\bguided tour\b/,
  /\btour (?:the )?(?:website|web|site|app|platform|dashboard)\b/,
  /\bpresent (?:the |this )?(?:website|web|site|app|platform|dashboard|pathfinder|all)\b/,
  /\bppt presentation\b/,
  /\bgive (?:a )?(?:full )?(?:presentation|demo)\b/,
  /\bdemo (?:the |this )?(?:website|web|site|app|platform|pathfinder)\b/,
  /\bwebsite present chey\b/,
  /\bexplain chesi chupinchu\b/,
  /\bdemo ivvu\b/,
  /\banni\s+slid\w*\b/,
  /\bprathi\s+slid\w*\b/,
  /\b(?:explain|walk through|show|go through|present) all (?:the )?(?:(?:6|six) )?slides?\b/,
  /\b(?:whole|entire|full) (?:website|site|app|dashboard)\b/,
  /\bslide by slide\b/,
  /\bgive (?:me )?(?:a )?tour\b/,
  /\btour of (?:the |this )?(?:website|site|app|dashboard)\b/,
  /\bwalk me through (?:the |this )?(?:website|site|app|dashboard|pathfinder|everything)\b/,
  /\bexplain (?:the |this )?(?:website|site|app|pathfinder)\b/,
];

// A length/brevity ask ("in two lines", "briefly", "tl;dr") means a short spoken summary, never the 6-slide tour.
const BREVITY_RX =
  /\b(?:in \d{1,3} (?:lines?|sentences?|words?)|(?:one|two|three|1|2|3) (?:lines?|sentences?)|briefly|brief|short|shortly|quick|quickly|summar\w*|tl;?dr)\b/;
// An explicit tour/all-slides ask still starts the tour even when it is phrased "quick".
const EXPLICIT_TOUR_RX = /\b(?:tour|slide by slide|(?:all|every|each) (?:the )?(?:(?:6|six) )?slides?)\b/;

/** True when the user asked for a short answer and did not explicitly ask for a tour. */
export function isBriefSummaryRequest(rawText: string): boolean {
  const clean = norm(rawText);
  return BREVITY_RX.test(clean) && !EXPLICIT_TOUR_RX.test(clean);
}

export function extractRequestedSlides(rawText: string): string[] {
  const clean = norm(rawText);
  if (!clean) return [];

  // 1. Explicit full 6-slide tour / live PPT presentation requests (a brief/N-line ask is a summary, not a tour)
  if (FULL_TOUR_PATTERNS.some((pattern) => pattern.test(clean))) {
    return isBriefSummaryRequest(clean) ? [] : [...WORKSPACE_SLIDE_ORDER];
  }

  // 2. Specific slide number(s) — ONLY when "slide" / "slides" is explicitly mentioned
  if (!/\bslides?\b/.test(clean)) return [];

  const normalizedNums = clean.replace(
    /\b(one|first|1st|01|two|second|2nd|02|three|third|3rd|03|four|fourth|4th|04|five|fifth|5th|05|six|sixth|6th|06)\b/g,
    (m) => SLIDE_WORD_TO_NUM[m] || m
  );

  const picked: number[] = [];
  const pushNum = (n: number) => {
    if (n >= 1 && n <= 6 && !picked.includes(n)) picked.push(n);
  };

  // Match ranges like "slides 2 to 5" or "slides 2-5" or "slides 2 through 5"
  const rangeRx = /\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6])\s*(?:to|-|–|through)\s*(?:slide\s*)?([1-6])\b/g;
  let rm: RegExpExecArray | null;
  while ((rm = rangeRx.exec(normalizedNums)) !== null) {
    const start = Number(rm[1]);
    const end = Number(rm[2]);
    if (start <= end) {
      for (let i = start; i <= end; i++) pushNum(i);
    } else {
      for (let i = start; i >= end; i--) pushNum(i);
    }
  }

  // Match lists after "slide(s)": "slides 4 and 5", "slide 4, 5", "slide 4 & slide 5"
  const afterSlideRx =
    /\bslides?\s*(?:number\s*)?(?:#\s*)?([1-6](?:\s*(?:,|and|&|\+|slide|slides)\s*(?:number\s*)?(?:#\s*)?[1-6])*)/g;
  let am: RegExpExecArray | null;
  while ((am = afterSlideRx.exec(normalizedNums)) !== null) {
    const nums = am[1].match(/[1-6]/g) || [];
    for (const s of nums) pushNum(Number(s));
  }

  // Match prefix lists before "slide(s)": "4 and 5 slides", "4th and 5th slides"
  const beforeSlideRx =
    /\b([1-6](?:\s*(?:,|and|&|\+)\s*[1-6])*)\s+slides?\b/g;
  let bm: RegExpExecArray | null;
  while ((bm = beforeSlideRx.exec(normalizedNums)) !== null) {
    const nums = bm[1].match(/[1-6]/g) || [];
    for (const s of nums) pushNum(Number(s));
  }

  return picked.map((n) => WORKSPACE_SLIDE_ORDER[n - 1]);
}

function syncLivePageContext(patch: Record<string, any>) {
  if (typeof window === "undefined") return;
  const prev = (window as any).__DAS_PAGE_CONTEXT__ || {};
  (window as any).__DAS_PAGE_CONTEXT__ = {
    ...prev,
    ...patch,
    timestamp: Date.now(),
  };
}

function goToTab(tabRaw: string, navigate?: (path: string) => void) {
  const rawSlug = norm(tabRaw).replace(/\s+/g, "-");
  const tab = CANONICAL_TAB_MAP[rawSlug] || rawSlug;
  const aliasLabel = TAB_ALIASES[tab]?.[0] || tab;
  emitCustomEvent("das-cancel-tour");
  syncLivePageContext({
    activeTab: tab,
    tabTitle: aliasLabel.replace(/\b\w/g, (c) => c.toUpperCase()),
  });
  emitCustomEvent("pathfinder:agent-action", {
    toolName: "navigate_dashboard_tab",
    args: { tabName: rawSlug, canonicalTab: tab },
  });

  if (navigate) navigate(`/?tab=${encodeURIComponent(tab)}`);

  // Highlight the exact header tab button (never fuzzy-click unrelated in-page buttons)
  if (typeof document !== "undefined") {
    const exactTabBtn = document.getElementById(`tab-${tab}`);
    if (exactTabBtn && isVisible(exactTabBtn)) {
      flash(exactTabBtn);
    }
  }
  return { status: "navigated", ok: true, navigated: true, explain: `Switched to ${aliasLabel}` };
}

/* ------------------------------------------------------------------ */
/* Client action confirmations & delayed DOM helpers                  */
/* ------------------------------------------------------------------ */
const DEFAULT_CLIENT_ACTION_REPLY = "Done on screen. What would you like next?";
let lastClientAction: { reply: string; at: number } | null = null;

function noteClientAction(reply: string) {
  lastClientAction = { reply, at: Date.now() };
}

/** Short local confirmation for the latest client-side action (empty when none ran recently). */
export function getRecentClientActionReply(maxAgeMs = 15000): string {
  if (!lastClientAction || Date.now() - lastClientAction.at > maxAgeMs) return "";
  return lastClientAction.reply;
}

function currentActiveTab(): string {
  return (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__?.activeTab) || "overview";
}

/** Runs `act` once `selector` is rendered (a tab mounts asynchronously after navigation). */
function whenElement<T extends HTMLElement>(selector: string, act: (el: T) => void, attempts = 12) {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const el = document.querySelector<T>(selector);
  if (el) {
    act(el);
  } else if (attempts > 0) {
    window.setTimeout(() => whenElement(selector, act, attempts - 1), 150);
  }
}

const WHAT_IF_SLIDER_IDS: Record<string, string> = {
  cgpa: "whatif-slider-cgpa",
  coding: "whatif-slider-coding-index-dsa-",
  communication: "whatif-slider-communication-viva",
  internships: "whatif-slider-internships",
  backlogs: "whatif-slider-active-backlogs",
};

function isWhatIfSimulatorVisible(): boolean {
  return typeof document !== "undefined" && Boolean(document.getElementById(WHAT_IF_SLIDER_IDS.cgpa));
}

/** Moves a What-If simulator slider (never the saved profile) so the simulated probability recomputes. */
function setWhatIfSlider(field: string, value: number) {
  const id = WHAT_IF_SLIDER_IDS[field];
  if (!id) return null;
  whenElement<HTMLInputElement>(`#${id}`, (el) => {
    flash(el);
    setNativeValue(el, String(value));
  });
  const explain = `Set the What-If ${field} slider to ${value}. Your saved profile is unchanged.`;
  noteClientAction(explain);
  return { status: "simulated", ok: true, field, value, savedProfileChanged: false, explain };
}

const RESUME_TEXT_SELECTOR = "#resume-raw-text-input";
const RESUME_ANALYZE_SELECTOR = '[data-agent-id="analyze-resume-btn"]';

function resumeHasInput(): boolean {
  if (typeof document === "undefined") return false;
  const text = document.querySelector<HTMLTextAreaElement>(RESUME_TEXT_SELECTOR)?.value.trim();
  const files = document.querySelector<HTMLInputElement>("#resume-pdf-upload")?.files;
  return Boolean(text) || Boolean(files && files.length > 0);
}

function analyzeResumeOnScreen(navigateFn?: (path: string) => void) {
  const ready = resumeHasInput();
  executeWebsiteControl({ action: "navigate", route: "resume" }, navigateFn);
  whenElement<HTMLTextAreaElement>(RESUME_TEXT_SELECTOR, (textArea) => {
    const btn = document.querySelector<HTMLButtonElement>(RESUME_ANALYZE_SELECTOR);
    if (btn && !btn.disabled) {
      realClick(btn);
    } else {
      textArea.scrollIntoView({ block: "center", behavior: "smooth" });
      flash(textArea);
      textArea.focus();
    }
  });
  noteClientAction(
    ready
      ? "Running the ATS resume analysis now. Results appear in the Resume Lab in about 30 seconds."
      : "I opened the Resume Lab. Please paste your resume text in the box or upload a PDF, then say analyze my resume."
  );
}

function verifyGitHubOnScreen(username: string, navigateFn?: (path: string) => void) {
  executeWebsiteControl({ action: "navigate", route: "projects" }, navigateFn);
  whenElement<HTMLInputElement>("#github-proof-username", (input) => {
    setNativeValue(input, username);
    // Let React commit the new value before the form submit handler reads it.
    window.setTimeout(() => {
      const submit = input.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submit) realClick(submit);
    }, 80);
  });
  noteClientAction(`Verifying GitHub user ${username} in the GitHub Proof audit now.`);
}

const INTERVIEW_WORKSPACE_INTENTS: Array<{ tab: "defense" | "mock-interview"; pattern: RegExp }> = [
  { tab: "mock-interview", pattern: /\bcompany\s*(?:and|&)\s*project\s+defen[cs]e\b/ },
  { tab: "defense", pattern: /\b(?:project|viva|star)\s+defen[cs]e\b/ },
  { tab: "mock-interview", pattern: /\b(?:company\s+)?mock\s+interviews?(?:\s+workspace)?\b/ },
];
const OPEN_VERB_RX = /\b(?:open|go\s+to|show|start|launch|switch\s+to|take\s+me\s+to)\b/;
const GITHUB_VERIFY_RX =
  /\b(?:verify|check|audit)\s+(?:my\s+)?github\s+(?:(?:user(?:name)?|account|profile)\s+)?(?!(?:proof|audit|repos?|profile|account|username)\b)([a-z\d][a-z\d-]{0,38})\b/i;

function tryInterviewWorkspaceIntent(clean: string): boolean {
  if (!OPEN_VERB_RX.test(clean)) return false;
  const hit = INTERVIEW_WORKSPACE_INTENTS.find((intent) => intent.pattern.test(clean));
  if (!hit) return false;
  emitCustomEvent("das-navigate", { tab: hit.tab });
  syncLivePageContext({ activeTab: "interview", tabTitle: "03 Coding & Viva Arena" });
  noteClientAction(
    hit.tab === "defense"
      ? "Opened Company & Project Defense in project-defense mode."
      : "Opened the Company & Project Defense mock interview workspace."
  );
  return true;
}

const PROFILE_NUMBER_RX =
  /\b(?:set|change|update|make)(?: my)? (cgpa|backlogs?|internships?)(?: (?:to|as) | *= *| )(\d+(?:\.\d+)?)\b/;

function tryProfileNumberIntent(clean: string, navigateFn?: (path: string) => void): boolean {
  const match = clean.match(PROFILE_NUMBER_RX);
  if (!match) return false;
  const rawField = match[1];
  const field = rawField === "cgpa" || rawField.endsWith("s") ? rawField : `${rawField}s`;
  const parsed = Number.parseFloat(match[2]);
  const value = field === "cgpa" ? Math.min(10, Math.max(0, parsed)) : Math.trunc(parsed);
  const wantsWhatIf = /\b(?:what[\s-]?if|simulat\w*)\b/.test(clean);
  if (wantsWhatIf || isWhatIfSimulatorVisible()) {
    if (currentActiveTab() !== "projects") {
      executeWebsiteControl({ action: "navigate", route: "projects" }, navigateFn);
    }
    setWhatIfSlider(field, value);
  } else {
    emitCustomEvent("das-update-profile", { field, value });
  }
  return true;
}

const IMPROVE_CHANCES_RX =
  /\bshow\s+me\s+how\b[^.?!]{0,40}?\bimprove\s+my\s+(?:placement\s+)?(?:chances?|odds|probability|readiness)\b/;
// "Improve my chances at poker / of winning the lottery" is not placement advice; an explicit
// placement word ("placement", "job", "internship", "company", ...) still keeps the intent.
const NON_PLACEMENT_CHANCES_RX =
  /\b(?:poker|blackjack|roulette|casino|lottery|lotto|jackpot|raffle|gambl\w*|bet|bets|betting|wager\w*|games?|gaming|match|tournament|chess|cricket|football|sports?|fantasy|dating|date|tinder)\b/;
const PLACEMENT_SUBJECT_RX =
  /\b(?:placements?|placed|jobs?|intern\w*|interviews?|hired|hiring|offers?|company|companies|campus|careers?|roles?|recruit\w*)\b/;

function isPlacementImproveChancesRequest(clean: string): boolean {
  if (!IMPROVE_CHANCES_RX.test(clean)) return false;
  return !NON_PLACEMENT_CHANCES_RX.test(clean) || PLACEMENT_SUBJECT_RX.test(clean);
}

const CLIENT_TAB_INTENTS: Array<{ route: string; patterns: RegExp[] }> = [
  { route: "focus_on_das", patterns: [/\bfocus\s+on\s+das\b/, /\bhide\s+dashboard\b/] },
  { route: "show_dashboard", patterns: [/\bshow\s+(?:the\s+)?dashboard\b/, /\bexit\s+focus\b/, /\bdashboard\s+ki\s+vellu\b/] },
  {
    route: "projects",
    patterns: [
      /\b(?:open|go\s+to|show|switch\s+to|navigate(?:\s+to)?)\s+(?:the\s+)?(?:what[\s-]?if(?:\s*&\s*github(?:\s+proof)?)?|github\s+proof(?:\s+of\s+work)?|ml\s+simulator|counterfactual|(?:project\s+)?blueprints?|projects?)\b/,
      /\b(?:what[\s-]?if|github\s+proof|(?:project\s+)?blueprints?)\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "interview",
    patterns: [
      /\b(?:open|go\s+to|start|launch|show|switch\s+to)\s+(?:the\s+)?(?:(?:live\s+)?coding(?:\s*&\s*viva)?(?:\s+arena)?|viva\s+arena|mock\s+interview)\b/,
      /\b(?:open|go\s+to|start|show|switch\s+to)\s+(?:the\s+)?(?:project\s+)?defense\b/,
      /\b(?:coding\s+arena|viva\s+arena|mock\s+interview)\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "resume",
    patterns: [
      /\b(?:open|go\s+to|show|switch\s+to)\s+(?:the\s+)?(?:1[\s-]?click\s+)?(?:jd(?:\s*&\s*resume)?(?:\s+tailor|\s+matcher|\s+lab)?|(?:ats\s+)?resume(?:\s+studio|\s+tailor|\s+lab)?)\b/,
      /\b(?:resume(?:\s+studio|\s+tailor|\s+lab)?|jd\s*(?:tailor|matcher|lab))\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "analytics",
    patterns: [
      /\b(?:open|go\s+to|show|switch\s+to)\s+(?:the\s+)?(?:cohort(?:\s*&\s*roadmap|\s+analytics)?|dataset(?:\s*&\s*roadmap)?|(?:6-week\s+)?roadmap)\b/,
      /\b(?:cohort|dataset|roadmap|analytics)\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "progress",
    patterns: [
      /\b(?:open|go\s+to|show|switch\s+to)\s+(?:my\s+|the\s+)?progress(?:\s+journey)?\b/,
      /\b(?:my\s+)?progress\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "skills",
    patterns: [
      /\b(?:open|go\s+to|show|switch\s+to)\s+(?:the\s+)?skill\s+gap\b/,
    ],
  },
  {
    route: "branches",
    patterns: [/\b(?:open|go\s+to|show|switch\s+to)\s+(?:the\s+)?branches\b/],
  },
  {
    route: "roles",
    patterns: [/\b(?:open|go\s+to|show|switch\s+to)\s+(?:the\s+)?target\s+roles?\b/],
  },
  {
    route: "profile",
    patterns: [
      /\b(?:open|go to|show|switch to) (?:my |the )?profile(?: settings| ?& ?settings| and settings)?\b/,
      /\bprofile\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
  {
    route: "overview",
    patterns: [
      /\b(?:open|go\s+to|return\s+to|show|switch\s+to)\s+(?:the\s+)?(?:overview(?:\s+slide)?|dashboard)\b/,
      /\boverview(?:\s+slide)?\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/,
    ],
  },
];

export function navigateToBlueprintOnScreen(
  rawQueryOrId: string,
  navigateFn?: (path: string) => void
) {
  const { project, index } = findBestMatchingBlueprint(rawQueryOrId, DEFAULT_PROJECT_CATALOG);
  const steps = buildProjectExecutionSteps(project, index);
  syncLivePageContext({
    activeTab: "projects",
    tabTitle: "04 What-If & GitHub Proof",
    activeProject: project.title,
    projectTitle: project.title,
  });
  if (typeof window !== "undefined") {
    (window as any).__DAS_PENDING_PROJECT_HIGHLIGHT__ = {
      projectId: project.id,
      query: rawQueryOrId,
      openGuide: true,
      ts: Date.now(),
    };
  }
  emitCustomEvent("das-toggle-focus", { focus: false });
  emitCustomEvent("das-navigate", { tab: "projects", projectId: project.id });
  goToTab("projects", navigateFn);
  if (typeof window !== "undefined") {
    window.setTimeout(() => {
      emitCustomEvent("das-highlight-project", {
        projectId: project.id,
        target: project.id,
        query: rawQueryOrId,
        openGuide: true,
      });
    }, 120);
  }
  return {
    status: "executed",
    ok: true,
    navigated: true,
    projectId: project.id,
    blueprintNumber: index,
    title: project.title,
    difficulty: project.difficulty,
    category: project.category || "software",
    techStack: project.techStack,
    architectureSummary: project.architectureSummary,
    resumeBullet: project.resumeBullet,
    buildSteps: steps,
    explain: `Opened Slide 04 What-If & GitHub Proof with recommended project idea: ${project.title}`,
  };
}

export function tryExecuteClientAutomationIntent(
  rawQuery: string,
  navigateFn?: (path: string) => void
): boolean {
  const before = lastClientAction;
  const handled = runClientAutomationIntent(rawQuery, navigateFn);
  if (handled && lastClientAction === before) noteClientAction(DEFAULT_CLIENT_ACTION_REPLY);
  return handled;
}

function runClientAutomationIntent(
  rawQuery: string,
  navigateFn?: (path: string) => void
): boolean {
  const clean = norm(rawQuery);
  if (!clean) return false;
  if (tryProfileNumberIntent(clean, navigateFn)) return true;
  if (/\b(?:analy[sz]e|scan|check|review|audit)\s+(?:my\s+|the\s+)?(?:resume|cv)\b/.test(clean)) {
    analyzeResumeOnScreen(navigateFn);
    return true;
  }
  const githubMatch = rawQuery.match(GITHUB_VERIFY_RX);
  if (githubMatch) {
    verifyGitHubOnScreen(githubMatch[1], navigateFn);
    return true;
  }
  if (tryInterviewWorkspaceIntent(clean)) return true;
  const branchMatch = clean.match(
    /\b(?:set|change|update|switch)\s+(?:my\s+)?branch\s+(?:to\s+)?(cse|ece|eee|mech|mechanical|civil|it|aiml|csm|csd|iot|other)\b/
  );
  if (branchMatch) {
    const rawBranch = branchMatch[1].toLowerCase();
    const normalizedBranch = rawBranch === "mech" ? "Mechanical" : rawBranch === "iot" ? "IoT" : rawBranch === "other" ? "Other" : rawBranch.toUpperCase();
    emitCustomEvent("das-update-profile", { field: "branch", value: normalizedBranch });
    return true;
  }
  if (/\b(?:load|enable|use)\s+(?:sample|demo)\s+profile\b/.test(clean)) {
    emitCustomEvent("das-demo-profile", { action: "load" });
    return true;
  }
  if (/\b(?:clear|reset)\s+(?:sample|demo)\s+profile\b/.test(clean)) {
    emitCustomEvent("das-demo-profile", { action: "clear" });
    return true;
  }
  if (/\b(?:open|show|export)\s+(?:one[\s-]?page|1[\s-]?page)\s+resume\b/.test(clean)) {
    emitCustomEvent("das-open-resume-builder");
    noteClientAction("Opened your one-page ATS resume. Press Back or Esc to return to the dashboard.");
    return true;
  }
  if (/\b(?:scroll\s+down|kindaki\s+scroll|kindiki\s+vellu)\b/.test(clean)) {
    window.scrollBy({ top: window.innerHeight * 0.78, behavior: "smooth" });
    return true;
  }
  if (/\b(?:scroll\s+up|paiki\s+scroll|paiki\s+vellu)\b/.test(clean)) {
    window.scrollBy({ top: -window.innerHeight * 0.78, behavior: "smooth" });
    return true;
  }
  if (/\b(?:scroll\s+(?:to\s+)?top|top\s+of\s+page|modatiki\s+vellu)\b/.test(clean)) {
    window.scrollTo({ top: 0, behavior: "smooth" });
    return true;
  }

  // Instant Coding Studio Compiler Intents (<50ms client-side drawer & run control)
  if (/\b(?:close|exit|hide)\s+(?:the\s+)?(?:compiler|coding\s*studio|code\s*editor)\b/.test(clean) || /\bcompiler\s+close\s+chey\b/.test(clean)) {
    syncLivePageContext({ compilerOpen: false });
    void codingStudioController.execute({ action: "close" });
    return true;
  }
  if (/\b(?:stop)\s+(?:the\s+)?(?:code|execution|running|compiler)\b/.test(clean)) {
    void codingStudioController.execute({ action: "stop_code" });
    return true;
  }
  if (/^\s*(?:run|execute|compile(?:\s+and\s+run)?)\s+(?:the\s+)?(?:code|program)\s*$/i.test(clean) || /\bcode\s+run\s+chey\b/.test(clean)) {
    void codingStudioController.execute({ action: "run_code" });
    return true;
  }
  const openCompilerMatch =
    clean.match(
      /\b(?:open|launch|start|show|switch\s+to)\s+(?:the\s+)?(?:(c\+\+|cpp|c#|csharp|python|py|java|javascript|js|typescript|ts|sql|sqlite|go|golang|rust|php|c)\s+)?(?:compiler|coding\s*studio|code\s*editor)\b/i
    ) ||
    clean.match(
      /\b(?:(c\+\+|cpp|c#|csharp|python|py|java|javascript|js|typescript|ts|sql|sqlite|go|golang|rust|php|c)\s+)?(?:compiler|coding\s*studio|code\s*editor)\s+(?:open\s+chey|open\s+chesi|chupinchu)\b/i
    );
  if (openCompilerMatch) {
    const rawLang = (openCompilerMatch[1] || "python").toLowerCase();
    const detectedLang = normalizeLanguage(rawLang);
    syncLivePageContext({
      compilerOpen: true,
      compilerLanguage: detectedLang,
    });
    void codingStudioController.execute({
      action: openCompilerMatch[1] ? "switch_language" : "open",
      language: detectedLang,
      auto_run: false,
    });
    return true;
  }

  if (/\b(?:next|switch\s+to\s+next)\s+language\b/i.test(clean)) {
    void codingStudioController.execute({ action: "next_language" });
    return true;
  }
  if (/\b(?:previous|prev|last)\s+language\b/i.test(clean)) {
    void codingStudioController.execute({ action: "prev_language" });
    return true;
  }
  if (/\b(?:back\s+to\s+front|last\s+to\s+first|reverse\s+tour)\b/i.test(clean)) {
    executeWebsiteControl({ action: "back_to_front" }, navigateFn);
    return true;
  }
  if (/\b(?:front\s+to\s+back|first\s+to\s+last|full\s+website\s+tour)\b/i.test(clean)) {
    executeWebsiteControl({ action: "front_to_back" }, navigateFn);
    return true;
  }
  if (/^\s*(?:go\s+to\s+)?(?:next|forward)\s+slide\b/i.test(clean)) {
    executeWebsiteControl({ action: "next_slide" }, navigateFn);
    return true;
  }
  if (/^\s*(?:go\s+to\s+)?(?:previous|prev|back)\s+slide\b/i.test(clean)) {
    executeWebsiteControl({ action: "prev_slide" }, navigateFn);
    return true;
  }
  if (/^\s*(?:go\s+to\s+)?(?:first\s+slide|start\s+slide)\b/i.test(clean)) {
    executeWebsiteControl({ action: "first_slide" }, navigateFn);
    return true;
  }
  if (/^\s*(?:go\s+to\s+)?(?:last\s+slide|final\s+slide)\b/i.test(clean)) {
    executeWebsiteControl({ action: "last_slide" }, navigateFn);
    return true;
  }
  const scrollMatch = clean.match(/\bscroll\s+(?:to\s+(?:the\s+)?)?(top|bottom|up|down)\b/i);
  if (scrollMatch) {
    runTool("scroll_page", { direction: scrollMatch[1].toLowerCase() }, navigateFn);
    return true;
  }

  // Portfolio project / blueprint picker (requires explicit project/blueprint/capstone keyword so coding problems aren't hijacked)
  const isSpecificBlueprintIntent =
    /\b(?:pick|select|choose|suggest|recommend|give|find|explain|build|chupinchu|ivvu|teesukellu|theesukellu)\b[\s\S]*\b(?:project|blueprint|capstone|portfolio)\b/.test(
      clean
    ) ||
    /\b(?:small|chinna|starter|easy|beginner|rag|graphrag|hardware|iot|solar|drone|robotics)\s+(?:project|blueprint|capstone)s?\b/.test(
      clean
    ) ||
    /\b(?:blueprint ?# ?\d{1,2}|blueprint \d{1,2}|blueprint\d{1,2})\b/.test(clean);

  if (isSpecificBlueprintIntent) {
    navigateToBlueprintOnScreen(rawQuery, navigateFn);
    return true;
  }

  // Authoritative slide & multi-slide tour detection (handled strictly via cancellable Home.tsx tour manager)
  const requestedSlides = extractRequestedSlides(clean);
  if (requestedSlides.length >= 2) {
    emitCustomEvent("das-toggle-focus", { focus: false });
    emitCustomEvent("das-guided-tour", { slides: requestedSlides, intervalMs: 6500 });
    return true;
  }
  if (requestedSlides.length === 1) {
    executeWebsiteControl({ action: "navigate", route: requestedSlides[0] }, navigateFn);
    return true;
  }

  // "Show me how you would improve my chances (for Amazon)" -> open the What-If simulator, which
  // shows which profile change raises the placement probability most; the model then gives the advice.
  if (isPlacementImproveChancesRequest(clean)) {
    executeWebsiteControl({ action: "navigate", route: "projects" }, navigateFn);
    noteClientAction(
      "Opened Slide 04 What-If & GitHub Proof: move the sliders to see which change raises your placement probability most."
    );
    return true;
  }

  for (const intent of CLIENT_TAB_INTENTS) {
    if (intent.patterns.some((rx) => rx.test(clean))) {
      if (intent.route === "focus_on_das") {
        executeWebsiteControl({ action: "focus_das" as any, route: "focus_on_das" }, navigateFn);
      } else if (intent.route === "show_dashboard") {
        executeWebsiteControl({ action: "show_dashboard" as any, route: "show_dashboard" }, navigateFn);
      } else {
        executeWebsiteControl({ action: "navigate", route: intent.route }, navigateFn);
      }
      return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Tool Declarations (Website Control + Online Compiler + Profile)    */
/* ------------------------------------------------------------------ */
export const PATHFINDER_TOOLS: { functionDeclarations: FunctionDeclaration[] }[] = [
  {
    functionDeclarations: [
      {
        name: "navigate_dashboard_tab",
        description: "Switches the active tab inside the Pathfinder dashboard.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: {
            tabName: {
              type: ToolSchemaType.STRING,
              description:
                "'overview', 'projects', 'defense', 'interview', 'resume', 'roadmap', 'skill-gap', 'what-if', 'branches', 'roles', 'missions', 'profile', or 'cohort'."
            }
          },
          required: ["tabName"]
        }
      },
      {
        name: "open_blueprint",
        description: "Opens and scrolls to one of the 28 capstone blueprints (1 to 28) with its 5-step build guide.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: { blueprintNumber: { type: ToolSchemaType.NUMBER, description: "Blueprint 1 to 28" } },
          required: ["blueprintNumber"]
        }
      },
      {
        name: "select_project_blueprint",
        description:
          "Recommends a matching portfolio project idea (small/starter, intermediate, advanced, software, RAG, hardware, or by branch/topic) with architecture and build steps, and opens Slide 04 What-If & GitHub Proof so the student can simulate adding it and verify their GitHub repository proof-of-work.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: {
            query: {
              type: ToolSchemaType.STRING,
              description: "Search or scope query such as 'small', 'starter', 'rag', 'hardware', 'CSE', or project title/id",
            },
            project_id: {
              type: ToolSchemaType.STRING,
              description: "Optional exact project blueprint id, e.g. 'proj-sde-1'",
            },
          },
          required: ["query"],
        },
      },
      {
        name: "list_clickables",
        description: "Lists visible buttons, links, tabs and inputs on the current page.",
        parameters: { type: ToolSchemaType.OBJECT, properties: {} }
      },
      {
        name: "click_element",
        description: "Clicks a button, link or tab on the page by its visible text.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: { label: { type: ToolSchemaType.STRING, description: "Visible text on button" } },
          required: ["label"]
        }
      },
      {
        name: "type_text",
        description: "Types text into an input box on the page.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: {
            text: { type: ToolSchemaType.STRING },
            target: { type: ToolSchemaType.STRING },
            submit: { type: ToolSchemaType.BOOLEAN }
          },
          required: ["text"]
        }
      },
      {
        name: "scroll_page",
        description: "Scrolls the page: up, down, top or bottom.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: { direction: { type: ToolSchemaType.STRING } },
          required: ["direction"]
        }
      },
      {
        name: "read_page",
        description: "Reads visible headings and text of the current page.",
        parameters: { type: ToolSchemaType.OBJECT, properties: {} }
      },
      {
        name: "update_student_profile",
        description:
          "Directly updates the student's live Pathfinder profile fields (cgpa, branch, backlogs, coding, communication, internships, targetRole) and recalculates placement readiness.",
        parameters: {
          type: ToolSchemaType.OBJECT,
          properties: {
            field: { type: ToolSchemaType.STRING, description: "Profile field: cgpa, branch, backlogs, coding, communication, internships, or targetRole" },
            value: { type: ToolSchemaType.STRING, description: "New value, e.g. '8.9' or 'AIML'" }
          },
          required: ["field", "value"]
        }
      }
    ]
  }
];

export function runTool(
  name: string,
  args: Record<string, any>,
  navigate?: (path: string) => void
): { status: string; navigated?: boolean; explain?: string;[key: string]: any } {
  try {
    switch (name) {
      case "navigate_dashboard_tab":
        return goToTab(String(args.tabName || ""), navigate);

      case "open_blueprint": {
        const n = Number(args.blueprintNumber);
        return navigateToBlueprintOnScreen(`blueprint ${n}`, navigate);
      }

      case "select_project_blueprint": {
        const q = String(args.project_id || args.projectId || args.query || "small");
        return navigateToBlueprintOnScreen(q, navigate);
      }

      case "list_clickables": {
        const items = allClickables()
          .slice(0, 50)
          .map((el) => labelOf(el))
          .filter(Boolean);
        return { status: "ok", ok: true, items };
      }

      case "click_element": {
        const el = findByLabel(String(args.label || ""));
        if (!el)
          return {
            status: "not_found",
            ok: false,
            explain: `"${args.label}" not found on screen.`
          };
        realClick(el);
        return { status: "clicked", ok: true, explain: `Clicked "${labelOf(el)}"` };
      }

      case "type_text": {
        const inputs = Array.from(document.querySelectorAll<HTMLElement>("input, textarea")).filter(
          isVisible
        );
        const el = ((args.target && findByLabel(String(args.target), inputs)) || inputs[0]) as
          | HTMLInputElement
          | HTMLTextAreaElement
          | undefined;
        if (!el) return { status: "not_found", ok: false, explain: "Input box not found" };
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        flash(el);
        el.focus();
        setNativeValue(el, String(args.text || ""));
        if (args.submit) {
          ["keydown", "keypress", "keyup"].forEach((t) =>
            el.dispatchEvent(
              new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
            )
          );
        }
        return { status: "typed", ok: true, explain: `Typed in "${labelOf(el)}"` };
      }

      case "scroll_page": {
        const d = norm(String(args.direction || "down"));
        if (d === "top") window.scrollTo({ top: 0, behavior: "smooth" });
        else if (d === "bottom")
          window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
        else
          window.scrollBy({
            top: (d === "up" ? -1 : 1) * window.innerHeight * 0.8,
            behavior: "smooth"
          });
        return { status: "scrolled", ok: true, explain: `Scrolled ${d}` };
      }

      case "update_student_profile": {
        const field = String(args.field || "").trim();
        const value = args.value;
        const numeric = Number(value);
        if (isWhatIfSimulatorVisible() && WHAT_IF_SLIDER_IDS[field] && Number.isFinite(numeric)) {
          return setWhatIfSlider(field, numeric)!;
        }
        if (typeof window !== "undefined" && field && value !== undefined) {
          window.dispatchEvent(
            new CustomEvent("das-update-profile", { detail: { field, value } })
          );
        }
        return { status: "updated", ok: true, updated: true, field, value, explain: `Updated ${field} to ${value}` };
      }

      case "read_page": {
        const heads = Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3"))
          .filter(isVisible)
          .map((h) => h.innerText.trim())
          .filter(Boolean)
          .slice(0, 15);
        const root = (document.querySelector("main") as HTMLElement | null) || document.body;
        return {
          status: "ok",
          ok: true,
          title: document.title,
          headings: heads,
          text: root.innerText.replace(/\s+/g, " ").slice(0, 1500)
        };
      }

      default:
        window.dispatchEvent(
          new CustomEvent("pathfinder:agent-action", { detail: { toolName: name, args } })
        );
        return {
          status: "executed",
          ok: true,
          tool: name,
          args,
          navigated: false,
          explain: `Executed ${name}`
        };
    }
  } catch (e: any) {
    return { status: "error", ok: false, explain: `Tool error: ${e?.message || e}` };
  }
}

export interface ToolCallArgs {
  route?: string;
  selector?: string;
  action?: "navigate" | "scroll" | "click";
}

export function executeBrowserTool(
  args: ToolCallArgs,
  navigateFn?: (path: string) => void
) {
  if (args.route && navigateFn) {
    navigateFn(args.route);
  } else if (args.route) {
    window.history.pushState({}, "", args.route);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  if (args.selector) {
    setTimeout(() => {
      const el = document.querySelector(args.selector!);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (args.action === "click" && el instanceof HTMLElement) {
          el.click();
        }
      }
    }, 350);
  }
}

export interface WebsiteControlArgs {
  action:
    | "navigate"
    | "scroll"
    | "click"
    | "highlight"
    | "next_slide"
    | "prev_slide"
    | "previous_slide"
    | "first_slide"
    | "last_slide"
    | "front_to_back"
    | "back_to_front"
    | "focus_das"
    | "show_dashboard"
    | string;
  route?: string;
  selector?: string;
  direction?: "up" | "down" | "top" | "bottom" | string;
}

export function executeWebsiteControl(
  args: WebsiteControlArgs,
  navigateFn?: (route: string) => void
): { ok: boolean; action?: string; route?: string; explain?: string; [key: string]: any } {
  const act = (args.action || "").toLowerCase().trim();
  const rawRoute = (args.route || "").trim();
  const routeNorm = rawRoute.toLowerCase().replace(/^\/+/, "");

  // 0. Focus on DAS / Show Dashboard automation
  if (act === "focus_das" || routeNorm === "focus_on_das" || routeNorm === "focus-on-das") {
    emitCustomEvent("das-toggle-focus", { focus: true });
    return { ok: true, action: "focus_das", explain: "Focused on DAS 3D Mentor." };
  }
  if (act === "show_dashboard" || routeNorm === "show_dashboard" || routeNorm === "show-dashboard") {
    emitCustomEvent("das-toggle-focus", { focus: false });
    return { ok: true, action: "show_dashboard", explain: "Returned focus to dashboard." };
  }

  // 0b. Relative slide navigation & full front-to-back / back-to-front tours
  if (act === "front_to_back" || act === "back_to_front") {
    const slides =
      act === "back_to_front"
        ? [...WORKSPACE_SLIDE_ORDER].reverse()
        : [...WORKSPACE_SLIDE_ORDER];
    emitCustomEvent("das-toggle-focus", { focus: false });
    emitCustomEvent("das-guided-tour", { slides, intervalMs: 6500 });
    return { ok: true, action: act, slides, explain: `Started ${act} tour.` };
  }
  if (
    act === "next_slide" ||
    act === "prev_slide" ||
    act === "previous_slide" ||
    act === "first_slide" ||
    act === "last_slide"
  ) {
    const currentTab = currentActiveTab();
    const curIdx = Math.max(
      0,
      WORKSPACE_SLIDE_ORDER.indexOf(currentTab as (typeof WORKSPACE_SLIDE_ORDER)[number])
    );
    const total = WORKSPACE_SLIDE_ORDER.length;
    const nextTab =
      act === "next_slide"
        ? WORKSPACE_SLIDE_ORDER[(curIdx + 1) % total]
        : act === "prev_slide" || act === "previous_slide"
          ? WORKSPACE_SLIDE_ORDER[(curIdx - 1 + total) % total]
          : act === "first_slide"
            ? WORKSPACE_SLIDE_ORDER[0]
            : WORKSPACE_SLIDE_ORDER[total - 1];
    emitCustomEvent("das-toggle-focus", { focus: false });
    goToTab(nextTab, navigateFn);
    return { ok: true, action: act, route: nextTab, explain: `Switched to slide ${nextTab}.` };
  }

  // 0c. Directional scrolling (never fuzzy-click a button on 'up'/'down'/'top'/'bottom'!)
  const dirCandidate = norm(args.direction || (act === "scroll" ? args.selector : ""));
  if (
    act === "scroll" &&
    (dirCandidate === "up" || dirCandidate === "down" || dirCandidate === "top" || dirCandidate === "bottom")
  ) {
    const scrollRes = runTool("scroll_page", { direction: dirCandidate }, navigateFn);
    return { ok: Boolean(scrollRes.ok), action: "scroll", direction: dirCandidate, explain: scrollRes.explain };
  }

  // 1. Navigate to target slide / tab / route cleanly
  if (rawRoute) {
    const knownRouteToTab: Record<string, string> = {
      dashboard: "overview",
      overview: "overview",
      blueprints: "projects",
      "resume-studio": "resume",
      "jd-tailor": "resume",
      "jd-matcher": "resume",
      "mock-interview": "interview",
      "live-coding": "interview",
      "coding-arena": "interview",
      skills: "skills",
      projects: "projects",
      analytics: "analytics",
      "cohort-roadmap": "analytics",
      roadmap: "analytics",
      resume: "resume",
      branches: "branches",
      defense: "interview",
      progress: "progress",
      "my-progress": "progress",
      my_progress: "progress",
      journey: "progress",
      "progress-journey": "progress",
      profile: "profile",
      interview: "interview",
      action: "overview",
      roles: "roles",
      missions: "analytics",
    };
    const mappedTab = knownRouteToTab[routeNorm];
    if (mappedTab) {
      emitCustomEvent("das-toggle-focus", { focus: false });
      goToTab(mappedTab, navigateFn);
    } else if (rawRoute.startsWith("/") && !rawRoute.startsWith("//")) {
      if (navigateFn) {
        navigateFn(rawRoute);
      } else if (typeof window !== "undefined") {
        window.history.pushState({}, "", rawRoute);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    } else {
      emitCustomEvent("das-toggle-focus", { focus: false });
      goToTab(rawRoute, navigateFn);
    }
  }

  // 2. Scroll to or click DOM element on the page (supports CSS selector OR visible label)
  if (args.selector) {
    const resolveTarget = (): HTMLElement | null => {
      if (typeof document === "undefined") return null;
      let el: HTMLElement | null = null;
      try {
        el = document.querySelector(args.selector!) as HTMLElement | null;
      } catch {
        el = null;
      }
      if (!el) {
        el = findByLabel(args.selector!);
      }
      return el;
    };

    const actOnEl = (el: HTMLElement) => {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.style.transition = "box-shadow 0.4s ease";
      el.style.boxShadow = "0 0 28px rgba(253, 0, 83, 0.65)";
      window.setTimeout(() => {
        el.style.boxShadow = "";
      }, 2200);
      if (act === "click") {
        realClick(el);
      }
    };

    if (!rawRoute) {
      const immediate = resolveTarget();
      if (immediate) {
        actOnEl(immediate);
        return {
          ok: true,
          action: act || "click",
          clicked: labelOf(immediate) || args.selector,
          explain: `${act === "click" ? "Clicked" : "Scrolled to"} "${labelOf(immediate) || args.selector}".`,
        };
      }
      if (act === "click") {
        return {
          ok: false,
          action: "click",
          explain: `Could not find "${args.selector}" on the current screen.`,
        };
      }
    }

    setTimeout(() => {
      const el = resolveTarget();
      if (el) actOnEl(el);
    }, 350);
  }

  return {
    ok: true,
    action: act || "navigate",
    route: rawRoute || undefined,
    explain: rawRoute ? `Navigated to ${rawRoute}.` : "Completed website action.",
  };
}

export async function executeWebsiteTool(
  name: string,
  args: Record<string, any>,
  navigate?: any
): Promise<{ status: string; navigated?: boolean; explain?: string;[key: string]: any }> {
  return runTool(name, args, navigate);
}

export async function executeToolCall(
  toolCall: ToolCallPayload | string,
  navigate?: any,
  args?: Record<string, any>
): Promise<any> {
  const name = typeof toolCall === "string" ? toolCall : toolCall.name;
  const toolArgs =
    typeof toolCall === "string"
      ? args || {}
      : toolCall.args || (toolCall as any).arguments || {};
  return runTool(name, toolArgs, navigate);
}

export function snapshot(): Record<string, any> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { url: "", title: "", activeTab: "overview" };
  }
  return {
    url: window.location.href,
    title: document.title,
    activeTab: new URLSearchParams(window.location.search).get("tab") || "overview"
  };
}

/* ------------------------------------------------------------------ */
/* Built-In Multi-Language Online Compiler Tool                       */
/* ------------------------------------------------------------------ */

export interface CodeTaskPayload {
  language: string;
  title: string;
  code: string;
  explanation: string;
  compilerUrl?: string;
}

// Built-In Multi-Language Live Online Compiler Studio
export async function handleCodeGenerationAndCompiler(
  args: {
    action?: string;
    language: string;
    program_title?: string;
    source_code?: string;
    logic_explanation?: string;
  },
  _onCodeReady?: (payload: CodeTaskPayload) => void
): Promise<Record<string, any>> {
  const langKey = (args.language || "python").toLowerCase().trim();
  const studioAction = args.action === "clear" ? "delete_code" : "write_code";
  return await codingStudioController.execute({
    action: studioAction,
    language: langKey,
    program_title: args.program_title || `${langKey.toUpperCase()} Program`,
    source_code: args.source_code || "",
    logic_explanation: args.logic_explanation || "",
    auto_run: studioAction === "write_code",
  });
}
