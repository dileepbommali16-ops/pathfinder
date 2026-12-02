/**
 * Login-to-Logout Live Activity Monitor for DAS.
 * Tracks strictly real in-session events (visited slides, clicks, code runs, ATS/interview/arena scores)
 * from login until logout, and resets cleanly on logout. Zero fabricated metrics.
 */

import { getRoadmapCompletedCount, readProgressEvents } from "./progressTracker";

export interface ActivityEntry {
  action: string;
  detail: string;
  at: number;
}

interface SessionMonitorState {
  loginAt: number;
  userEmail: string;
  userName: string;
  role: string;
  visitedSlides: string[];
  recentActions: ActivityEntry[];
}

const STORAGE_KEY = "pathfinder_live_activity_v1";
const MAX_VISITED = 24;
const MAX_ACTIONS = 15;

let memoryState: SessionMonitorState | null = null;

function persist(state: SessionMonitorState | null) {
  memoryState = state;
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore storage quota errors
  }
}

function loadState(): SessionMonitorState | null {
  if (memoryState) return memoryState;
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.loginAt === "number") {
      memoryState = {
        loginAt: parsed.loginAt,
        userEmail: String(parsed.userEmail || ""),
        userName: String(parsed.userName || ""),
        role: String(parsed.role || ""),
        visitedSlides: Array.isArray(parsed.visitedSlides) ? parsed.visitedSlides.slice(-MAX_VISITED) : [],
        recentActions: Array.isArray(parsed.recentActions) ? parsed.recentActions.slice(-MAX_ACTIONS) : [],
      };
      return memoryState;
    }
  } catch {
    // ignore malformed storage
  }
  return null;
}

export function startSessionMonitor(identity: {
  userEmail?: string;
  userName?: string;
  role?: string;
}) {
  const existing = loadState();
  const nextEmail = String(identity.userEmail || "").trim().toLowerCase();
  const nextName = String(identity.userName || "").trim();
  const nextRole = String(identity.role || "").trim();

  if (existing && existing.userEmail === nextEmail && nextEmail) {
    existing.userName = nextName || existing.userName;
    existing.role = nextRole || existing.role;
    persist(existing);
    return;
  }

  const fresh: SessionMonitorState = {
    loginAt: Date.now(),
    userEmail: nextEmail,
    userName: nextName,
    role: nextRole,
    visitedSlides: [],
    recentActions: [
      {
        action: "login",
        detail: nextName || nextEmail || "session started",
        at: Date.now(),
      },
    ],
  };
  persist(fresh);
}

export function recordSlideVisit(slideId: string, slideTitle?: string) {
  const cleanId = String(slideId || "").trim().toLowerCase();
  if (!cleanId) return;
  const st = loadState() || {
    loginAt: Date.now(),
    userEmail: "",
    userName: "",
    role: "",
    visitedSlides: [],
    recentActions: [],
  };
  const lastSlide = st.visitedSlides[st.visitedSlides.length - 1];
  if (lastSlide !== cleanId) {
    st.visitedSlides = [...st.visitedSlides, cleanId].slice(-MAX_VISITED);
    st.recentActions = [
      ...st.recentActions,
      {
        action: "slide",
        detail: slideTitle ? `${cleanId} (${slideTitle})` : cleanId,
        at: Date.now(),
      },
    ].slice(-MAX_ACTIONS);
    persist(st);
  }
}

export function recordUserActivity(action: string, detail: string) {
  const cleanAct = String(action || "").trim().slice(0, 32);
  const cleanDet = String(detail || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!cleanAct || !cleanDet) return;
  const st = loadState() || {
    loginAt: Date.now(),
    userEmail: "",
    userName: "",
    role: "",
    visitedSlides: [],
    recentActions: [],
  };
  const last = st.recentActions[st.recentActions.length - 1];
  if (last && last.action === cleanAct && last.detail === cleanDet && Date.now() - last.at < 2000) {
    return;
  }
  st.recentActions = [
    ...st.recentActions,
    { action: cleanAct, detail: cleanDet, at: Date.now() },
  ].slice(-MAX_ACTIONS);
  persist(st);
}

export function clearSessionMonitor() {
  persist(null);
}

export interface ActivityMonitorSnapshot {
  loginAt: number;
  sessionMinutes: number;
  visitedSlides: string[];
  recentActions: string[];
  bestAts: number | null;
  arenaAvg: number | null;
  arenaCount: number;
  interviewAvg: number | null;
  interviewCount: number;
  roadmapWeeksDone: number;
  totalProgressEvents: number;
}

export function getActivitySnapshot(): ActivityMonitorSnapshot {
  const st = loadState();
  const loginAt = st?.loginAt || Date.now();
  const sessionMinutes = Math.max(0, Math.round((Date.now() - loginAt) / 60000));
  const events = readProgressEvents();

  const atsScores = events.filter((e) => e.type === "ats").map((e) => e.score);
  const arenaScores = events.filter((e) => e.type === "arena").map((e) => e.score);
  const interviewScores = events
    .filter((e) => e.type === "interview" || e.type === "defense")
    .map((e) => e.score);

  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

  return {
    loginAt,
    sessionMinutes,
    visitedSlides: st ? [...st.visitedSlides] : [],
    recentActions: st ? st.recentActions.slice(-8).map((a) => `${a.action}:${a.detail}`) : [],
    bestAts: atsScores.length ? Math.max(...atsScores) : null,
    arenaAvg: avg(arenaScores),
    arenaCount: arenaScores.length,
    interviewAvg: avg(interviewScores),
    interviewCount: interviewScores.length,
    roadmapWeeksDone: getRoadmapCompletedCount(),
    totalProgressEvents: events.length,
  };
}
