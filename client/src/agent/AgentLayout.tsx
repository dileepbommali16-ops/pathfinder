import { logDebug } from "@/lib/log";
import { apiFetch } from "@/lib/apiClient";
import { AvatarBoundary } from "./AvatarBoundary";
import React, { lazy, useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { dasSocket, UserHonorificRole } from "./agentSocket";
import { dedupeLiveTranscript, getEarlierHudTurns, type HudTurn } from "./transcriptUtils";
import {
  codingStudioController,
  SUPPORTED_LANGUAGES,
  normalizeLanguage,
  getLanguageSpec,
  getAdjacentLanguage,
  normalizeCodingAction,
  applyCodeEdit,
  applyCodeDelete,
  formatNumberedCode,
  CodingStudioActionArgs,
} from "./codingStudioController";
import { audioEngine, speaker } from "./audioIO";
import { presenterEngine } from "./presenterEngine";
import {
  CodeTaskPayload,
  tryExecuteClientAutomationIntent,
  navigateToBlueprintOnScreen,
  getRecentClientActionReply,
  getOfflineSlideExplanation,
} from "./toolRunner";
import { API_BASE, getSessionId, getToken } from "@/lib/apiClient";
import { runCodeWithParallelFallback } from "@/lib/compileRace";
import { getCareerAgentResponse } from "@/lib/careerAgent";
import { recordUserActivity, getActivitySnapshot } from "@/lib/activityMonitor";
import {
  getUserRole,
  getHonorificKey,
  getRememberedGuestName,
  setRememberedGuestName,
  extractGuestIntroducedName,
  isPureGuestNameIntroduction,
  stripLeadingGreetingPrefix,
  normalizeQueryForMatch,
  HonorificKey,
} from "@/lib/auth";
import { isPlaceholderCandidateName } from "@/types/profile";
import { toast } from "sonner";
import {
  AudioLines,
  Mic,
  PenLine,
  SendHorizontal,
  Code2,
  ChevronDown,
  ChevronUp,
  Play,
  Square,
  Trash2,
  Copy,
  X,
  AlertCircle,
  Terminal,
  Loader2,
} from "lucide-react";

function getInitialGreeting(roleKey: HonorificKey): string {
  void roleKey;
  return "Ready — Say 'Hi' or ask anything.";
}

function isPureHiGreeting(text: string): boolean {
  return /^\s*(?:(?:hi+|hello+|hey+|namaste|good\s*(?:morning|afternoon|evening)|yo+|hola|sup|hai+|hlo+|namaskaram)(?:\s+(?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?|das(?:\s+ai)?)[\s!.,?]*$/i.test(
    (text || "").trim()
  );
}

function cleanHudReplyText(raw: string): string {
  if (!raw) return "";
  if (typeof window !== "undefined") {
    const actionRegex = /<!--\s*ACTION:\s*(\{[\s\S]*?\})\s*-->/g;
    let m: RegExpExecArray | null = null;
    while ((m = actionRegex.exec(raw)) !== null) {
      try {
        const parsed = JSON.parse(m[1]);
        if (parsed?.type === "NAVIGATE_TAB" && parsed?.target) {
          window.dispatchEvent(new CustomEvent("das-navigate", { detail: { tab: parsed.target } }));
        } else if (parsed?.type === "HIGHLIGHT_PROJECT" && parsed?.target) {
          navigateToBlueprintOnScreen(String(parsed.target));
        } else if (parsed?.type === "OPEN_MODAL" && parsed?.target === "one_page_resume") {
          window.dispatchEvent(new CustomEvent("das-open-resume-builder"));
        } else if (parsed?.type === "UPDATE_PROFILE" && parsed?.field) {
          window.dispatchEvent(
            new CustomEvent("das-update-profile", {
              detail: { field: parsed.field, value: parsed.value },
            })
          );
        } else if (parsed?.type === "SCROLL_TO" && parsed?.target) {
          const targetStr = String(parsed.target).trim();
          const el =
            document.getElementById(targetStr.replace(/^#/, "")) ||
            (() => {
              try {
                return document.querySelector(targetStr);
              } catch {
                return null;
              }
            })();
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
        } else if (parsed?.type === "SET_FILTER" && parsed?.target) {
          window.dispatchEvent(
            new CustomEvent("das-set-filter", {
              detail: { target: parsed.target, value: parsed.value },
            })
          );
        }
      } catch {
        // Ignore malformed action tag
      }
    }
  }
  return dedupeLiveTranscript(raw).trim();
}

function isAgentNameQuery(text: string): boolean {
  const clean = normalizeQueryForMatch(stripLeadingGreetingPrefix(text, true));
  return /^(?:what(?:'s|\s+is)\s+(?:your|ur)\s+name|who\s+are\s+(?:you|u)|tell\s+me\s+(?:your|ur)\s+name|nee\s+peru\s+enti|your\s+name)$/i.test(
    clean
  );
}

function isCapabilitiesQuery(text: string): boolean {
  const clean = normalizeQueryForMatch(stripLeadingGreetingPrefix(text, true));
  return /^(?:(?:what|wt|wht)\s+(?:all\s+)?(?:(?:can|do|will)\s+(?:you|u)|(?:you|u)(?:\s+(?:can|will))?)\s+do(?:\s+(?:for\s+me|here|on\s+this\s+website|in\s+this\s+website))?|what\s+are\s+(?:your|ur)\s+capabilit\w*|how\s+can\s+(?:you|u)\s+help(?:\s+me)?|nuvvu\s+em\s+chey\w*|em\s+cheyyagalav\w*)$/i.test(
    clean
  );
}

function getExactCapabilitiesReply(roleKey: HonorificKey): string {
  const addr =
    roleKey === "boss"
      ? "Boss"
      : roleKey === "madam"
        ? "Madam"
        : roleKey === "sir"
          ? "Sir"
          : getRememberedGuestName() || "there";
  return (
    `I'm DAS, your Pathfinder voice assistant, ${addr}. ` +
    `I can navigate and explain all 6 slides when you ask, audit your resume and target job descriptions, ` +
    `open our 11-language online compiler to write, fix, edit, and run code, update your CGPA or profile live, ` +
    `coach you through mock interviews and project defense, and answer real-world questions honestly — ` +
    `just tell me whichever slide or task you want me to open.`
  );
}

/** Name on the guest's stored profile/session ("Guest Student" for a plain guest login). */
function getStoredGuestProfileName(): string {
  if (typeof window === "undefined") return "";
  try {
    const draft = JSON.parse(localStorage.getItem("pathfinder_profile_draft") || "{}");
    return String(draft?.fullName || localStorage.getItem("userName") || "").trim();
  } catch {
    // Blocked storage or a corrupt draft simply means no stored name is known.
    return "";
  }
}

function getExactHiReply(roleKey: HonorificKey, greetCount: number): string {
  if (roleKey === "guest") {
    const storedName = getStoredGuestProfileName();
    const savedName =
      getRememberedGuestName() || (isPlaceholderCandidateName(storedName) ? "" : storedName);
    if (savedName) {
      return greetCount <= 0
        ? `Hi ${savedName}! What can I do for you?`
        : `Hi ${savedName}, I'm right here!`;
    }
    if (storedName) {
      // Known guest session ("Guest Student"): greet without asking for a name.
      return greetCount <= 0 ? "Hi! What can I do for you?" : "Hi there, I'm right here!";
    }
    return greetCount <= 0
      ? "Hi! What can I do for you? May I know your name?"
      : "Hi there! What can I do for you? Tell me your name once and I'll remember it!";
  }
  if (greetCount <= 0) {
    if (roleKey === "madam") return "Hi Madam! What can I do for you?";
    if (roleKey === "sir") return "Hi Sir! What can I do for you?";
    return "Hi Boss! What can I do for you?";
  }
  if (roleKey === "madam") return "Hi Madam, I'm here!";
  if (roleKey === "sir") return "Hi Sir, I'm here!";
  return "Hi Boss, I'm here!";
}

// Loaded on demand so three.js is not part of the first page download.
const Avatar3D = lazy(() => import("./Avatar3D").then((module) => ({ default: module.Avatar3D })));

export type DasLayoutMode = "background" | "docked";
export const DAS_LAYOUT: DasLayoutMode = "background";

// Where the 3D face sits in the "background" layout: a small docked corner box by default so it never
// shows through the cards. `?dasLayout=background` (or `?dasFace=fullscreen`) keeps the full-viewport backdrop.
export type DasFacePlacement = "corner" | "fullscreen";
const HUD_TRANSIENT_RX = /^(?:\[Interrupted|Mic paused|DAS Ready|Ready —|Online —|Listening|Connecting|DAS Speaking|DAS is reconnecting)/;
export const DAS_FACE_PLACEMENT: DasFacePlacement = "fullscreen";

function resolveInitialFacePlacement(): DasFacePlacement {
  if (typeof window === "undefined") return DAS_FACE_PLACEMENT;
  try {
    const params = new URLSearchParams(window.location.search);
    const face = params.get("dasFace");
    if (face === "corner" || face === "fullscreen") return face;
    if (params.get("dasLayout") === "background") return "fullscreen";
  } catch (err) { logDebug("AgentLayout", err); }
  return DAS_FACE_PLACEMENT;
}

function resolveInitialDasLayout(): DasLayoutMode {
  if (typeof window === "undefined") return DAS_LAYOUT;
  try {
    const param = new URLSearchParams(window.location.search).get("dasLayout");
    if (param === "docked" || param === "background") return param;
  } catch (err) { logDebug("AgentLayout", err); }
  return DAS_LAYOUT;
}

export const AgentLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const navigate = useNavigate();
  const [activeLayout] = useState<DasLayoutMode>(resolveInitialDasLayout);
  const [facePlacement] = useState<DasFacePlacement>(resolveInitialFacePlacement);

  // Authentication State: Check if user is logged into the main dashboard
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("logout") === "1") return false;
    if (params.get("username") || params.get("user") || params.get("demo") === "1") return true;
    return Boolean(localStorage.getItem("pathfinder_user"));
  });

  const [connected, setConnected] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isExecutingTool, setIsExecutingTool] = useState(false);
  const speakingOffTimerRef = useRef<number | null>(null);
  const [activeTab, setActiveTab] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return (window as any).__DAS_PAGE_CONTEXT__?.activeTab || "overview";
    }
    return "overview";
  });
  const [hudCollapsed, setHudCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    if (resolveInitialDasLayout() === "docked") return window.innerWidth < 1280;
    return false;
  });
  const prevActiveTabRef = useRef<string>(activeTab);
  const [focusMode, setFocusMode] = useState(false);
  const userToggledStageRef = useRef(false);
  const [, setRole] = useState<UserHonorificRole>(() => getHonorificKey());
  const [inputText, setInputText] = useState("");
  const [transcript, setTranscript] = useState(() => getInitialGreeting(getHonorificKey()));
  const [transcriptSource, setTranscriptSource] = useState<"ai" | "fallback">("ai");
  const setHudTranscript = (text: string, source: "ai" | "fallback" = "ai") => {
    setTranscript(text);
    setTranscriptSource(source);
  };
  const [userTranscript, setUserTranscript] = useState("");
  const compactTranscriptRef = useRef<HTMLDivElement>(null);
  const dockedTranscriptRef = useRef<HTMLDivElement>(null);
  const compactStickBottomRef = useRef(true);
  const dockedStickBottomRef = useRef(true);
  const prevCompactNodeRef = useRef<HTMLDivElement | null>(null);
  const prevDockedNodeRef = useRef<HTMLDivElement | null>(null);
  const handleTranscriptScroll = (
    el: HTMLDivElement,
    stickRef: React.MutableRefObject<boolean>
  ) => {
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 28;
  };
  const [micSilentWarning, setMicSilentWarning] = useState(false);
  const [micHealthHint, setMicHealthHint] = useState("");
  const [activeMicLabel, setActiveMicLabel] = useState("");
  const micBarRef = useRef<HTMLDivElement>(null);
  const micSilentRef = useRef(false);
  const presenterNarrationTokenRef = useRef<number | null>(null);
  const narratePresenterSlideRef = useRef<(slideId: string, tourToken: number) => void>(() => { });
  const selectedMicIdRef = useRef("");
  const activeMicLabelRef = useRef("");
  const runCodeLiveRef = useRef<(code: string, lang: string) => void>(() => { });
  const ensureSocketConnectedRef = useRef<() => void>(() => { });
  const askCoachNonceRef = useRef(0);
  const askCoachUnbindRef = useRef<(() => void) | null>(null);
  const restTtsAbortRef = useRef<AbortController | null>(null);
  const dispatchTurnRef = useRef<(q: string, ctx: Record<string, any>, mode: "coach" | "chat") => void>(() => { });
  const spokenGreetingKeyRef = useRef<string>("");
  const hiGreetCountRef = useRef<number>(0);
  const micBusyRef = useRef<boolean>(false);
  const micStartSeqRef = useRef<number>(0);
  const speechRecRef = useRef<any>(null);
  const speechRecTimerRef = useRef<number | null>(null);
  const lastAgentActivityAtRef = useRef<number>(0);
  const lastVoiceIntentRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const chatHistoryRef = useRef<HudTurn[]>([]);
  // State mirror of chatHistoryRef so the HUD can render a short scrollable history.
  const [hudHistory, setHudHistory] = useState<HudTurn[]>([]);
  const syncHudHistory = () => setHudHistory(chatHistoryRef.current.slice(-8));
  const lastHudUserRef = useRef<string>("");
  const transcriptRef = useRef<string>(transcript);
  const transcriptSourceRef = useRef<"ai" | "fallback">(transcriptSource);
  const userTranscriptRef = useRef<string>(userTranscript);
  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);
  useEffect(() => {
    transcriptSourceRef.current = transcriptSource;
  }, [transcriptSource]);
  useEffect(() => {
    userTranscriptRef.current = userTranscript;
  }, [userTranscript]);
  const lastAuthIdentityRef = useRef<string | null>(
    typeof window !== "undefined" ? (localStorage.getItem("userEmail") || "").toLowerCase() || null : null
  );

  // Live Multi-Language Code & Compiler Studio State
  const [codeTask, setCodeTask] = useState<CodeTaskPayload | null>(null);
  const [editableCode, setEditableCode] = useState("");
  const [stdinInput, setStdinInput] = useState("");
  const [compileOutput, setCompileOutput] = useState("");
  const [compileError, setCompileError] = useState("");
  const [isRunningCode, setIsRunningCode] = useState(false);
  const [runElapsedSec, setRunElapsedSec] = useState(0);
  const runAbortRef = useRef<AbortController | null>(null);
  const codeTaskRef = useRef<CodeTaskPayload | null>(null);
  const editableCodeRef = useRef<string>("");
  const stdinInputRef = useRef<string>("");
  const compileOutputRef = useRef<string>("");
  const compileErrorRef = useRef<string>("");
  const isRunningCodeRef = useRef<boolean>(false);
  useEffect(() => {
    codeTaskRef.current = codeTask;
  }, [codeTask]);
  useEffect(() => {
    editableCodeRef.current = editableCode;
  }, [editableCode]);
  useEffect(() => {
    stdinInputRef.current = stdinInput;
  }, [stdinInput]);
  useEffect(() => {
    compileOutputRef.current = compileOutput;
  }, [compileOutput]);
  useEffect(() => {
    compileErrorRef.current = compileError;
  }, [compileError]);
  useEffect(() => {
    isRunningCodeRef.current = isRunningCode;
    if (!isRunningCode) {
      setRunElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setRunElapsedSec(0);
    const id = window.setInterval(() => {
      setRunElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [isRunningCode]);

  // Surface failures from the shared text-only Puck recovery path.
  useEffect(() => {
    const onPuckVoiceError = (event: Event) => {
      const message = (event as CustomEvent)?.detail?.message;
      toast.error(
        typeof message === "string" && message.trim()
          ? message
          : "Gemini Puck voice could not play. Please retry."
      );
    };
    window.addEventListener("das-puck-voice-error", onPuckVoiceError);
    return () => window.removeEventListener("das-puck-voice-error", onPuckVoiceError);
  }, []);

  // Guided tour: narrate each next slide locally, and silence that narration the moment the tour ends.
  useEffect(() => {
    const onPresenterNarrate = (e: Event) => {
      const detail = (e as CustomEvent)?.detail || {};
      if (typeof detail.slideId !== "string" || typeof detail.token !== "number") return;
      narratePresenterSlideRef.current(detail.slideId, detail.token);
    };
    const unsubscribe = presenterEngine.subscribe((state) => {
      if (state.active || presenterNarrationTokenRef.current === null) return;
      presenterNarrationTokenRef.current = null;
      restTtsAbortRef.current?.abort();
      restTtsAbortRef.current = null;
      audioEngine.clearAudioQueue();
      speaker.stop();
    });
    window.addEventListener("das-presenter-narrate", onPresenterNarrate);
    return () => {
      window.removeEventListener("das-presenter-narrate", onPresenterNarrate);
      unsubscribe();
    };
  }, []);

  // Preload facecap.glb + MeshoptDecoder while on Landing/Sign-In so the full 3D hologram appears instantly on dashboard entry
  useEffect(() => {
    void import("./WireframeFace")
      .then((face) => face.preloadFacecapModel())
      .catch((err) => { logDebug("AgentLayout", err); });
  }, []);

  // Listen for login / logout & honorific changes across Pathfinder
  useEffect(() => {
    const resetConversationForSessionSwitch = (nextKey: HonorificKey) => {
      askCoachUnbindRef.current?.();
      askCoachUnbindRef.current = null;
      restTtsAbortRef.current?.abort();
      restTtsAbortRef.current = null;
      speaker.stop();
      audioEngine.clearAudioQueue();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("das-cancel-tour"));
      }
      setUserTranscript("");
      setInputText("");
      setCodeTask(null);
      chatHistoryRef.current = [];
      lastHudUserRef.current = "";
      syncHudHistory();
      spokenGreetingKeyRef.current = "";
      hiGreetCountRef.current = 0;
      setHudTranscript(getInitialGreeting(nextKey));
    };

    const syncRoleFromAuth = (explicitKey?: HonorificKey, forceReset = false) => {
      const nextKey = explicitKey || getHonorificKey();
      if (forceReset) {
        resetConversationForSessionSwitch(nextKey);
        dasSocket.warmup();
        void audioEngine.prefetchPuckTts(
          [getExactHiReply(nextKey, 0), getExactHiReply(nextKey, 1)],
          API_BASE
        );
      }
      setRole((prev) => {
        if (forceReset && dasSocket.isConnected) {
          dasSocket.reconnectForAccountSwitch(nextKey);
        } else if (prev !== nextKey) {
          if (!forceReset) setHudTranscript(getInitialGreeting(nextKey));
          void audioEngine.prefetchPuckTts(
            [getExactHiReply(nextKey, 0), getExactHiReply(nextKey, 1)],
            API_BASE
          );
          if (dasSocket.isConnected) {
            dasSocket.switchRole(nextKey);
          }
        }
        return nextKey;
      });
    };

    const handleAuthChange = (e: any) => {
      const nextAuth = typeof e.detail?.authenticated === "boolean" ? e.detail.authenticated : undefined;
      if (typeof nextAuth === "boolean") {
        setIsAuthenticated(nextAuth);
      }
      const nextIdentity = nextAuth === false
        ? null
        : (
          e.detail?.email ||
          localStorage.getItem("userEmail") ||
          ""
        )
          .toLowerCase()
          .trim() || null;
      const sessionChanged =
        nextAuth === false || nextIdentity !== lastAuthIdentityRef.current;
      lastAuthIdentityRef.current = nextIdentity;
      syncRoleFromAuth(e.detail?.honorificKey, sessionChanged);
    };
    const handleHonorificChange = (e: any) => {
      syncRoleFromAuth(e.detail?.honorificKey);
    };
    const handleStorage = () => {
      const authed = Boolean(localStorage.getItem("pathfinder_user"));
      setIsAuthenticated(authed);
      const nextIdentity = authed
        ? (localStorage.getItem("userEmail") || "").toLowerCase().trim() || null
        : null;
      const sessionChanged = !authed || nextIdentity !== lastAuthIdentityRef.current;
      lastAuthIdentityRef.current = nextIdentity;
      syncRoleFromAuth(undefined, sessionChanged);
    };
    window.addEventListener("pathfinder:auth-change", handleAuthChange);
    window.addEventListener("das:honorific-change", handleHonorificChange);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("pathfinder:auth-change", handleAuthChange);
      window.removeEventListener("das:honorific-change", handleHonorificChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const refreshMediaDevices = async () => {
    void audioEngine.autoSyncOutputDevice();
  };

  useEffect(() => {
    void refreshMediaDevices();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void refreshMediaDevices();
    };
    navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, []);

  // Forward live slide & visitor context so DAS knows what screen is active 24/7
  useEffect(() => {
    if (!isAuthenticated) return;
    let lastClickSyncAt = 0;

    const initialCtx = (window as any).__DAS_PAGE_CONTEXT__;
    if (initialCtx && typeof initialCtx === "object") {
      dasSocket.sendPageContext(initialCtx);
    }

    const onPageContext = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && typeof detail === "object") {
        if (typeof detail.activeTab === "string") {
          setActiveTab(detail.activeTab);
        }
        dasSocket.sendPageContext(detail);
      }
    };

    const onGlobalClick = (e: MouseEvent) => {
      const now = Date.now();
      if (now - lastClickSyncAt < 800) return;
      const target = (e.target as HTMLElement | null)?.closest("button, a, [role='tab']");
      if (!target) return;
      if (target.closest("[data-das-ignore]")) return;
      const label = (target.getAttribute("aria-label") || target.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60);
      if (!label) return;
      lastClickSyncAt = now;
      recordUserActivity("click", label);
      const cur = (window as any).__DAS_PAGE_CONTEXT__ || {};
      const act = getActivitySnapshot();
      const merged = {
        ...cur,
        lastClicked: label,
        recentActions: act.recentActions,
        sessionMinutes: act.sessionMinutes,
      };
      (window as any).__DAS_PAGE_CONTEXT__ = merged;
      dasSocket.sendPageContext(merged);
    };

    window.addEventListener("das:page-context", onPageContext);
    window.addEventListener("click", onGlobalClick, true);
    return () => {
      window.removeEventListener("das:page-context", onPageContext);
      window.removeEventListener("click", onGlobalClick, true);
    };
  }, [isAuthenticated, connected]);

  const requestRestCoachReply = async (
    query: string,
    ctx: Record<string, any> = {},
    priorHistory: Array<{ role: "user" | "assistant"; content: string }> = []
  ): Promise<{ reply: string; source: "ai" | "fallback" }> => {
    let parsedProfile: any = {};
    const activeHonorific = getUserRole();
    try {
      const profileJson =
        typeof window !== "undefined"
          ? localStorage.getItem("pathfinder_profile_draft") ||
          localStorage.getItem("pathfinder_profile")
          : null;
      parsedProfile = profileJson ? JSON.parse(profileJson) : {};
      const payload = {
        message: query,
        history: priorHistory,
        profile: {
          cgpa: ctx.cgpa ?? parsedProfile.cgpa ?? 0,
          backlogs: ctx.backlogs ?? parsedProfile.backlogs ?? parsedProfile.activeBacklogs ?? 0,
          internships: ctx.internships ?? parsedProfile.internships ?? 0,
          communication: ctx.communicationRating ?? parsedProfile.communication ?? 0,
          coding: ctx.codingConfidence ?? parsedProfile.coding ?? 0,
          target_role: ctx.targetRole ?? parsedProfile.targetRole ?? "",
          target_tier: parsedProfile.targetTier ?? "",
          branch: ctx.candidateBranch ?? ctx.branch ?? parsedProfile.branch ?? "",
        },
        active_tab: ctx.activeTab || "overview",
        page_context: {
          ...ctx,
          honorific: activeHonorific,
          userEmail: ctx.userEmail || (typeof window !== "undefined" ? localStorage.getItem("userEmail") || "" : ""),
          userName: ctx.userName || (typeof window !== "undefined" ? localStorage.getItem("userName") || "" : ""),
        },
      };

      const tryChatEndpoint = async (
        url: string,
        timeoutMs: number
      ): Promise<{ reply: string; source: "ai" | "fallback" } | null> => {
        const controller = new AbortController();
        const abortId = window.setTimeout(() => controller.abort(), timeoutMs);
        try {
          const bearerToken = getToken();
          const resp = await apiFetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Session-ID": getSessionId(),
              ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
            },
            signal: controller.signal,
            body: JSON.stringify(payload),
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data?.reply && typeof data.reply === "string" && data.reply.trim()) {
              const replySource: "ai" | "fallback" =
                data.source === "fallback" || data.fallback === true ? "fallback" : "ai";
              return { reply: data.reply.trim(), source: replySource };
            }
          }
        } catch {
          // Try next tier
        } finally {
          window.clearTimeout(abortId);
        }
        return null;
      };

      const canUseSameOriginEdge =
        typeof window !== "undefined" &&
        !Boolean((import.meta as any).env?.DEV) &&
        Boolean(
          window.location?.hostname &&
          window.location.hostname !== "localhost" &&
          window.location.hostname !== "127.0.0.1"
        );

      const endpoints = [
        ...(canUseSameOriginEdge ? [{ url: "/api/edge-chat", timeoutMs: 10500 }] : []),
        { url: `${API_BASE}/api/chat`, timeoutMs: 8000 },
      ];

      for (const ep of endpoints) {
        const res = await tryChatEndpoint(ep.url, ep.timeoutMs);
        if (res) return res;
      }
    } catch (err) { logDebug("AgentLayout", err); }
    return {
      reply: getCareerAgentResponse(query, priorHistory, parsedProfile, activeHonorific),
      source: "fallback",
    };
  };

  const ensureSocketConnected = () => {
    if (dasSocket.isConnected) return;
    const activeRole = getHonorificKey();
    setRole(activeRole);
    const prevTranscript = transcriptRef.current;
    if (
      prevTranscript === "Hi Sir! What can I do for you?" ||
      prevTranscript === "Hi Madam! What can I do for you?" ||
      prevTranscript === "Hi Boss! What can I do for you?" ||
      prevTranscript === "Hi! What can I do for you? May I know your name?"
    ) {
      setHudTranscript(getInitialGreeting(activeRole));
    }
    dasSocket.connect(
      activeRole,
      (text: string) => setHudTranscript(text),
      (status: boolean) => setConnected(status),
      (path: string) => navigate(path),
      (userText: string) => setUserTranscript(userText),
      () => {
        setHudTranscript("[Interrupted — Listening...]");
      },
      (payload: CodeTaskPayload) => {
        if (!payload) {
          setCodeTask(null);
          return;
        }
        setCodeTask(payload);
        setEditableCode(payload.code);
        setCompileOutput("Executing code live...");
        runCodeLiveRef.current(payload.code, payload.language);
      }
    );
  };
  ensureSocketConnectedRef.current = ensureSocketConnected;

  const deliverSyncedReply = (
    replyText: string,
    shouldContinueFn: () => boolean,
    options?: {
      forcePuckTts?: boolean;
      disablePresenterSync?: boolean;
      localTourNarration?: boolean;
      source?: "ai" | "fallback";
    }
  ) => {
    const cleanText = cleanHudReplyText(replyText) || replyText;
    const replySource: "ai" | "fallback" = options?.source ?? "ai";
    let textRevealed = false;
    let revealCapId: number | null = null;
    const revealTextOnce = () => {
      if (revealCapId !== null) {
        window.clearTimeout(revealCapId);
        revealCapId = null;
      }
      if (textRevealed || !shouldContinueFn()) return;
      textRevealed = true;
      setHudTranscript(cleanText, replySource);
      if (!options?.disablePresenterSync && presenterEngine.getState().active) {
        presenterEngine.startTimedNarration(cleanText, () => audioEngine.getPlaybackProgressFraction(), {
          allowSlideSwitch: !options?.localTourNarration,
        });
      }
    };
    // Hold HUD text until Puck PCM actually begins playing (onPlaybackStart) so chat & voice start together;
    // fall back to revealing text at 3.2s so UI never stalls while TTS finishes.
    revealCapId = window.setTimeout(revealTextOnce, 3200);
    chatHistoryRef.current = [
      ...chatHistoryRef.current,
      { role: "assistant" as const, content: cleanText, source: replySource },
    ].slice(-12);
    syncHudHistory();
    restTtsAbortRef.current?.abort();
    const ttsAc = new AbortController();
    restTtsAbortRef.current = ttsAc;
    void audioEngine
      .speakTextPuckOrLocal(cleanText, API_BASE, {
        signal: ttsAc.signal,
        shouldContinue: shouldContinueFn,
        onPlaybackStart: revealTextOnce,
        forcePuckTts: options?.forcePuckTts,
      })
      .then((played) => {
        const stillOwner =
          !ttsAc.signal.aborted && !audioEngine.wasLastSpeakSuperseded && shouldContinueFn();
        if (!played) {
          revealTextOnce();
          if (stillOwner) {
            presenterEngine.onSpeechEnded();
            toast.error("DAS Puck voice is unavailable. Check Gemini quota or audio permissions, then retry.");
          }
        } else if (stillOwner && options?.disablePresenterSync) {
          presenterEngine.onSpeechEnded();
        }
      })
      .catch((error) => {
        revealTextOnce();
        if (!ttsAc.signal.aborted && !audioEngine.wasLastSpeakSuperseded && shouldContinueFn()) {
          console.error("[DAS] Puck TTS playback failed:", error);
          toast.error("DAS Puck voice failed to play. Please retry your message.");
        }
      });
  };

  // Local per-slide narration that keeps a guided tour moving after the model's intro ends.
  // presenterEngine requests each next slide via "das-presenter-narrate"; the tour token makes
  // queued speech stop as soon as the tour is cancelled ("stop", das-cancel-tour) or replaced.
  const narratePresenterSlide = (slideId: string, tourToken: number) => {
    if (!presenterEngine.isTourCurrent(tourToken)) return;
    const nonce = ++askCoachNonceRef.current;
    presenterNarrationTokenRef.current = tourToken;
    deliverSyncedReply(
      getOfflineSlideExplanation(slideId),
      () => askCoachNonceRef.current === nonce && presenterEngine.isTourCurrent(tourToken),
      // Section spotlights stay in sync; slide changes come only from advanceOrEnd, so a cue in
      // this slide's text (e.g. "roadmap" on Slide 06) cannot skip ahead to the next planned slide.
      { localTourNarration: true }
    );
  };
  narratePresenterSlideRef.current = narratePresenterSlide;

  const dispatchTurnWithVoiceFallback = (
    queryText: string,
    ctx: Record<string, any>,
    mode: "coach" | "chat"
  ) => {
    askCoachUnbindRef.current?.();
    askCoachUnbindRef.current = null;
    restTtsAbortRef.current?.abort();
    restTtsAbortRef.current = null;
    const nonce = ++askCoachNonceRef.current;

    audioEngine.unlockAudio();
    audioEngine.clearAudioQueue();
    speaker.stop();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("das-cancel-tour"));
    }

    ensureSocketConnectedRef.current();

    let settled = false;
    let restReplyStarted = false;
    let timerId: number | null = null;
    const canUseSameOriginEdgeTurn =
      typeof window !== "undefined" &&
      !Boolean((import.meta as any).env?.DEV) &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      );
    const cleanup = () => {
      settled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      unsubSocket();
      unsubEdgeUpgrade();
      if (askCoachUnbindRef.current === cleanup) {
        askCoachUnbindRef.current = null;
      }
    };
    const unsubSocket = dasSocket.onAgentResponse(() => {
      restTtsAbortRef.current?.abort();
      restTtsAbortRef.current = null;
      cleanup();
    });
    const unsubEdgeUpgrade = canUseSameOriginEdgeTurn
      ? dasSocket.onEdgeUpgrade(() => {
        if (settled || askCoachNonceRef.current !== nonce) return;
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        void deliverRestReply();
      })
      : () => { };
    askCoachUnbindRef.current = cleanup;

    const latestTranscript = (transcriptRef.current || "").trim();
    const isTransientBanner =
      !latestTranscript ||
      latestTranscript === "Thinking & Executing..." ||
      latestTranscript === "Connecting to DAS Core..." ||
      latestTranscript === "[Interrupted — Listening...]" ||
      latestTranscript === "Mic paused." ||
      latestTranscript.startsWith("DAS Ready") ||
      latestTranscript.startsWith("Ready —") ||
      latestTranscript.startsWith("Online —") ||
      latestTranscript.startsWith("Listening...");
    const isUntouchedInitial =
      chatHistoryRef.current.length === 0 &&
      !userTranscriptRef.current.trim() &&
      latestTranscript === getInitialGreeting(getHonorificKey());
    if (!isTransientBanner && !isUntouchedInitial) {
      const prevEntry = chatHistoryRef.current[chatHistoryRef.current.length - 1];
      if (!prevEntry || prevEntry.role !== "assistant" || prevEntry.content !== latestTranscript) {
        chatHistoryRef.current.push({ role: "assistant", content: latestTranscript });
      }
    }
    const priorHistory = chatHistoryRef.current.slice(-10);
    chatHistoryRef.current = [
      ...chatHistoryRef.current,
      { role: "user" as const, content: queryText },
    ].slice(-12);
    syncHudHistory();

    // Capture and permanently remember Guest visitor's name on first mention so DAS never asks twice
    if (getHonorificKey() === "guest") {
      const awaitingName = /know your name|what(?:'s| is) your name|tell me your name/i.test(
        latestTranscript
      );
      const introduced = extractGuestIntroducedName(queryText, awaitingName);
      if (introduced) {
        const savedName = setRememberedGuestName(introduced);
        if (savedName) {
          dasSocket.syncGuestName(savedName);
          ctx = { ...ctx, userName: savedName, guestName: savedName };
          if (mode === "chat" && isPureGuestNameIntroduction(queryText, savedName)) {
            cleanup();
            const welcomeNameReply = `Nice to meet you, ${savedName}! I've saved your name, so I won't ask again. How can I help you explore Pathfinder today?`;
            deliverSyncedReply(welcomeNameReply, () => askCoachNonceRef.current === nonce);
            return;
          }
        }
      }
    }

    // Strict deterministic "What is your name?" & "What can you do?" replies (instant, exact across all roles)
    if (mode === "chat" && isAgentNameQuery(queryText)) {
      cleanup();
      dasSocket.muteActiveTurn(false);
      presenterEngine.stop();
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("das-cancel-tour"));
      deliverSyncedReply("I'm DAS, your assistant.", () => askCoachNonceRef.current === nonce, { disablePresenterSync: true });
      return;
    }

    if (mode === "chat" && isCapabilitiesQuery(queryText)) {
      cleanup();
      dasSocket.muteActiveTurn(false);
      presenterEngine.stop();
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("das-cancel-tour"));
      deliverSyncedReply(
        getExactCapabilitiesReply(getHonorificKey()),
        () => askCoachNonceRef.current === nonce,
        { disablePresenterSync: true }
      );
      return;
    }

    // Deterministic greetings always use Gemini Puck PCM TTS.
    // Do not let a conversational Live WS turn choose a different initial voice.
    if (mode === "chat" && isPureHiGreeting(queryText)) {
      const activeKey = getHonorificKey();
      const exactHi = getExactHiReply(activeKey, hiGreetCountRef.current);
      hiGreetCountRef.current += 1;
      cleanup();
      dasSocket.muteActiveTurn(false);
      presenterEngine.stop();
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("das-cancel-tour"));
      deliverSyncedReply(
        exactHi,
        () => askCoachNonceRef.current === nonce,
        { forcePuckTts: true }
      );
      return;
    }

    const deliverRestReply = async () => {
      if (restReplyStarted || settled || askCoachNonceRef.current !== nonce) return;
      restReplyStarted = true;
      const { reply: replyText, source: replySource } = await requestRestCoachReply(
        queryText,
        ctx,
        priorHistory
      );
      const cleanReply = cleanHudReplyText(replyText);
      if (
        !settled &&
        askCoachNonceRef.current === nonce &&
        cleanReply
      ) {
        cleanup();
        dasSocket.muteActiveTurn(false);
        deliverSyncedReply(cleanReply, () => askCoachNonceRef.current === nonce, {
          source: replySource,
        });
      }
    };

    const wasSocketReady = dasSocket.isSocketConnected;
    if (mode === "coach") {
      dasSocket.askCoach(queryText, ctx);
    } else {
      const intentKey = queryText.toLowerCase().trim();
      const recentSame =
        lastVoiceIntentRef.current.key === intentKey &&
        Date.now() - lastVoiceIntentRef.current.at < 1500;
      const clientRan = !recentSame && tryExecuteClientAutomationIntent(queryText, navigate);
      if (clientRan) {
        lastVoiceIntentRef.current = { key: intentKey, at: Date.now() };
      }
      const tourState = presenterEngine.getState();
      if (clientRan && tourState.active) {
        // The router just started a guided tour: local per-slide narration drives it, so the
        // model is not asked for a second (overlapping) narration of the same plan.
        cleanup();
        dasSocket.muteActiveTurn(false);
        narratePresenterSlide(tourState.slideId, presenterEngine.getTourToken());
        return;
      }
      const freshCtx =
        (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__) || {};
      ctx = {
        ...ctx,
        ...freshCtx,
        ...(clientRan
          ? { clientActionExecuted: true, clientActionResult: getRecentClientActionReply() }
          : {}),
      };
      if (dasSocket.isSocketConnected) {
        dasSocket.sendPageContext(ctx);
      }
      dasSocket.sendTextCommand(queryText);
    }
    // Keep Direct Live latency snappy (~2.6s ceiling) and bypass slow Render WS fallback fast (1.4s / 0.7s)
    const fallbackDelayMs = dasSocket.isDirectLiveConnected
      ? 2600
      : wasSocketReady
        ? 1400
        : 700;
    // Never race a second REST/TTS answer against a healthy Direct Gemini Live turn.
    // Direct Live already returns native Puck audio; its own watchdog handles a genuinely stalled turn.
    if (!dasSocket.isDirectLiveConnected) {
      timerId = window.setTimeout(() => {
        if (
          settled ||
          askCoachNonceRef.current !== nonce ||
          dasSocket.isAgentSpeaking ||
          audioEngine.isSpeaking()
        ) {
          return;
        }
        void deliverRestReply();
      }, fallbackDelayMs);
    }
  };
  dispatchTurnRef.current = dispatchTurnWithVoiceFallback;

  // Wire single-click "Ask Coach about this" cards and Mock Interview verbatim prompts directly into the live DAS HUD
  useEffect(() => {
    if (!isAuthenticated) return;

    const onAskCoach = (e: Event) => {
      const detail = (e as CustomEvent)?.detail || {};
      const query = typeof detail.query === "string" ? detail.query.trim() : "";
      if (!query) return;

      setHudCollapsed(false);
      setUserTranscript(query);
      setHudTranscript("Thinking & analyzing with DAS Coach...");

      const curCtx =
        (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__) || {};
      const mergedCtx = {
        ...curCtx,
        ...(detail.pageContext && typeof detail.pageContext === "object" ? detail.pageContext : {}),
        ...(detail.originTab ? { activeTab: detail.originTab } : {}),
        ...(detail.cardContext ? { cardContext: detail.cardContext } : {}),
      };
      dispatchTurnRef.current(query, mergedCtx, "coach");
    };

    const onInterviewerPrompt = (e: Event) => {
      const detail = (e as CustomEvent)?.detail || {};
      const question = typeof detail.question === "string" ? detail.question.trim() : "";
      if (!question) return;
      setHudCollapsed(false);
      dasSocket.muteActiveTurn();
      askCoachUnbindRef.current?.();
      askCoachUnbindRef.current = null;
      restTtsAbortRef.current?.abort();
      restTtsAbortRef.current = null;
      askCoachNonceRef.current += 1;

      const track = String(detail.track || "").toLowerCase();
      const trackLabel =
        track === "defense"
          ? "Project Defense Prompt"
          : track === "jd"
            ? "JD Match Verdict"
            : track === "arena"
              ? "Live Coding Arena"
              : track === "verdict"
                ? "Hiring Committee Verdict"
                : "Interviewer Prompt";
      setUserTranscript(trackLabel);
      setHudTranscript(question);
    };

    const onToggleFocusHud = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (typeof detail?.focus === "boolean") {
        setFocusMode(detail.focus);
        if (detail.focus) setHudCollapsed(false);
      } else {
        setFocusMode((prev) => {
          const next = !prev;
          if (next) setHudCollapsed(false);
          return next;
        });
      }
    };

    window.addEventListener("das-ask-coach", onAskCoach);
    window.addEventListener("das-interviewer-prompt", onInterviewerPrompt);
    window.addEventListener("das-toggle-focus", onToggleFocusHud);
    return () => {
      window.removeEventListener("das-ask-coach", onAskCoach);
      window.removeEventListener("das-interviewer-prompt", onInterviewerPrompt);
      window.removeEventListener("das-toggle-focus", onToggleFocusHud);
      askCoachUnbindRef.current?.();
      askCoachUnbindRef.current = null;
      restTtsAbortRef.current?.abort();
      restTtsAbortRef.current = null;
    };
  }, [isAuthenticated]);

  // Connect to Gemini Live multimodal agent ONLY when authenticated inside the dashboard
  // Keep `role` OUT of dependencies so toggling Sir/Madam never disconnects WS!
  useEffect(() => {
    if (!isAuthenticated) {
      dasSocket.disconnect();
      setMicActive(false);
      return;
    }

    // Wake Render backend proactively, warm Live upstream session if tab is visible, and pre-fetch primary Hi greeting lazily
    apiFetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch((err) => { logDebug("AgentLayout", err); });
    ensureSocketConnected();
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      dasSocket.warmup();
    }
    const activeKey = getHonorificKey();
    const prefetchTimer = window.setTimeout(() => {
      void audioEngine.prefetchPuckTts(
        [getExactHiReply(activeKey, 0), getExactHiReply(activeKey, 1)],
        API_BASE
      );
    }, 300);

    const prewarmAudio = () => {
      audioEngine.unlockAudio();
    };
    const unsubAgentActivity = dasSocket.onAgentResponse(() => {
      lastAgentActivityAtRef.current = Date.now();
    });
    window.addEventListener("pointerdown", prewarmAudio, { once: true, passive: true });
    window.addEventListener("keydown", prewarmAudio, { once: true, passive: true });

    return () => {
      unsubAgentActivity();
      window.clearTimeout(prefetchTimer);
      window.removeEventListener("pointerdown", prewarmAudio);
      window.removeEventListener("keydown", prewarmAudio);
      dasSocket.disconnect();
    };
  }, [isAuthenticated]);

  const beginMicStream = async (deviceId?: string) => {
    const startSeq = ++micStartSeqRef.current;
    micSilentRef.current = false;
    setMicSilentWarning(false);
    setMicHealthHint("");
    // Start capture immediately so iOS Safari / Android Chrome keep the synchronous tap gesture token for getUserMedia
    await audioEngine.startMicCapture((b64) => dasSocket.sendAudioChunk(b64), {
      deviceId: deviceId || undefined,
      rawMode: false,
      continuousStream: true,
      // Suppress echo only while DAS is actively speaking or running a tool (never mute while awaiting)
      shouldSuppressEcho: () =>
        audioEngine.isSpeaking() ||
        dasSocket.isAgentSpeaking ||
        dasSocket.isExecutingTool,
      onSpeechStart: () => {
        // Supersede any in-flight typed request so its fallback timer or TTS never overlaps new speech.
        askCoachNonceRef.current += 1;
        askCoachUnbindRef.current?.();
        askCoachUnbindRef.current = null;
        restTtsAbortRef.current?.abort();
        restTtsAbortRef.current = null;
        dasSocket.notifyUserSpeechStart();
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("das-cancel-tour"));
        }
        if (!dasSocket.isAgentSpeaking && !audioEngine.isSpeaking() && !dasSocket.isExecutingTool) {
          setHudTranscript("Listening...");
        }
      },
      onSpeechIdle: () => {
        // When connected via Render fallback (not Direct Live), commit the paused utterance immediately.
        dasSocket.sendFallbackAudioEndIfNeeded();
        if (!dasSocket.isAgentSpeaking && !audioEngine.isSpeaking()) {
          setHudTranscript("Executing request...");
        }
      },
      onBargeIn: () => {
        dasSocket.interruptByUser();
      },
      onAutoDeviceSwitch: (newDev) => {
        selectedMicIdRef.current = newDev.deviceId;
        activeMicLabelRef.current = newDev.label;
        setActiveMicLabel(newDev.label);
        setMicHealthHint("");
        toast.info(`Switched automatically to microphone: ${newDev.label}`);
      },
      onVoiceHealthAlert: (alert) => {
        const friendlyMsg =
          alert.issue === "low_volume"
            ? "Voice very faint — raise volume or bring mic closer"
            : "Earphone/bud mic unclear — check connection & volume";
        setMicHealthHint(friendlyMsg);
        setMicSilentWarning(true);
        toast.info(friendlyMsg);
      },
      onSignalStatus: (st) => {
        // Direct DOM meter update -> ZERO React re-renders per audio buffer (fixes typing lag & audio stutter!)
        if (micBarRef.current) {
          micBarRef.current.style.width = `${Math.max(4, Math.round(st.volume * 100))}%`;
        }
        if (st.deviceLabel && st.deviceLabel !== activeMicLabelRef.current) {
          activeMicLabelRef.current = st.deviceLabel;
          setActiveMicLabel(st.deviceLabel);
        }
        if (st.volume >= 0.015) {
          setMicHealthHint((prev) => (prev ? "" : prev));
        }
        const isSilent = st.silentMs >= 3000;
        if (isSilent !== micSilentRef.current) {
          micSilentRef.current = isSilent;
          setMicSilentWarning(isSilent);
        }
      },
    });
    if (startSeq !== micStartSeqRef.current) {
      return;
    }
    const lbl = audioEngine.activeMicLabel || "Default Microphone";
    activeMicLabelRef.current = lbl;
    setActiveMicLabel(lbl);
    setMicActive(true);
    void refreshMediaDevices();
    void audioEngine.autoSyncOutputDevice();
  };

  const stopParallelSpeechRec = () => {
    if (speechRecTimerRef.current !== null) {
      window.clearTimeout(speechRecTimerRef.current);
      speechRecTimerRef.current = null;
    }
    const rec = speechRecRef.current;
    speechRecRef.current = null;
    if (rec) {
      try {
        rec.onresult = null;
        rec.onend = null;
        rec.onerror = null;
        rec.stop();
      } catch (err) { logDebug("AgentLayout", err); }
    }
  };

  useEffect(() => {
    if (connected) {
      const hadRec = Boolean(speechRecRef.current);
      stopParallelSpeechRec();
      if (hadRec && micActive && !audioEngine.isMicTrackLive()) {
        void beginMicStream(selectedMicIdRef.current).catch((err) => { logDebug("AgentLayout", err); });
      }
    }
  }, [connected]);

  const startParallelSpeechRec = () => {
    stopParallelSpeechRec();
    if (typeof window === "undefined") return;
    // ONLY run browser SpeechRecognition as an offline fallback when Live WS is NOT connected.
    // When Live WS is active, Gemini Live owns the single audio stream so commands NEVER fire mid-sentence or double-speak!
    if (dasSocket.isSocketConnected) return;
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    try {
      const rec = new SR();
      rec.lang = "en-IN";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (ev: any) => {
        if (dasSocket.isSocketConnected) {
          stopParallelSpeechRec();
          return;
        }
        if (
          audioEngine.isSpeaking() ||
          dasSocket.isAgentSpeaking ||
          dasSocket.isExecutingTool ||
          dasSocket.isAwaitingResponse
        ) {
          return;
        }
        let interim = "";
        let finalized = "";
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const piece = (ev.results[i][0]?.transcript || "").trim();
          if (!piece) continue;
          if (ev.results[i].isFinal) {
            finalized += (finalized ? " " : "") + piece;
          } else {
            interim += (interim ? " " : "") + piece;
          }
        }
        if (interim && !finalized) {
          setUserTranscript(interim);
        }
        if (finalized) {
          const cleanSpoken = finalized.trim();
          const spokenKey = cleanSpoken.toLowerCase();
          const spokenAt = Date.now();
          setUserTranscript(cleanSpoken);
          const alreadyTriggered =
            lastVoiceIntentRef.current.key === spokenKey &&
            spokenAt - lastVoiceIntentRef.current.at < 1500;
          const ranLocally =
            !alreadyTriggered && tryExecuteClientAutomationIntent(cleanSpoken, navigate);
          if (ranLocally) {
            lastVoiceIntentRef.current = { key: spokenKey, at: spokenAt };
          }
          const offlineTour = presenterEngine.getState();
          if (ranLocally && offlineTour.active) {
            // A spoken tour request already started the tour: narrate slide 01 locally instead of
            // dispatching a model turn, which would cancel the tour (das-cancel-tour) and then
            // skip the same intent as a recent duplicate.
            narratePresenterSlideRef.current(offlineTour.slideId, presenterEngine.getTourToken());
            return;
          }
          const pageCtx =
            (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__) || {};
          const curCtx = ranLocally
            ? { ...pageCtx, clientActionExecuted: true, clientActionResult: getRecentClientActionReply() }
            : pageCtx;
          const nonceBefore = askCoachNonceRef.current;
          const delayMs = isPureHiGreeting(cleanSpoken) ? 0 : 250;
          window.setTimeout(() => {
            if (
              !dasSocket.isSocketConnected &&
              lastAgentActivityAtRef.current < spokenAt &&
              askCoachNonceRef.current === nonceBefore &&
              !dasSocket.isAgentSpeaking &&
              !dasSocket.isExecutingTool &&
              !dasSocket.isAwaitingResponse &&
              !audioEngine.isSpeaking()
            ) {
              dispatchTurnRef.current(cleanSpoken, curCtx, "chat");
            }
          }, delayMs);
        }
      };
      rec.onerror = () => { };
      rec.onend = () => {
        if (speechRecRef.current === rec && !dasSocket.isSocketConnected) {
          try {
            rec.start();
          } catch (err) { logDebug("AgentLayout", err); }
        }
      };
      speechRecRef.current = rec;
      rec.start();
    } catch (err) { logDebug("AgentLayout", err); }
  };

  const toggleMic = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    e?.currentTarget?.blur();
    if (micBusyRef.current) return;
    micBusyRef.current = true;
    try {
      audioEngine.unlockAudio();
      void audioEngine.autoSyncOutputDevice();
      ensureSocketConnected();
      dasSocket.warmup();

      if (!micActive) {
        restTtsAbortRef.current?.abort();
        restTtsAbortRef.current = null;
        speaker.stop();
        audioEngine.clearAudioQueue();
        dasSocket.notifyUserSpeechStart();
        try {
          await beginMicStream(selectedMicIdRef.current);
          if (!dasSocket.isSocketConnected) {
            if (speechRecTimerRef.current !== null) {
              window.clearTimeout(speechRecTimerRef.current);
            }
            // Defer SpeechRecognition until Live WS handshake settles so iOS/Android
            // never contend for microphone + audio output hardware at tap time.
            speechRecTimerRef.current = window.setTimeout(() => {
              speechRecTimerRef.current = null;
              if (!dasSocket.isSocketConnected) {
                startParallelSpeechRec();
              }
            }, 2200);
          } else {
            stopParallelSpeechRec();
          }
          setHudTranscript("Listening — finish your full sentence and I will execute your request first.");
        } catch {
          stopParallelSpeechRec();
          setHudTranscript("Mic Permission Denied! Browser address bar lo Mic allow cheyyandi.");
          toast.error("Please allow Microphone permission in your browser.");
        }
      } else {
        micStartSeqRef.current += 1;
        stopParallelSpeechRec();
        audioEngine.stopMicCapture();
        dasSocket.sendAudioStreamEnd();
        micSilentRef.current = false;
        if (micBarRef.current) micBarRef.current.style.width = "4%";
        setMicActive(false);
        setMicSilentWarning(false);
        setMicHealthHint("");
        setHudTranscript("Mic paused.");
      }
    } finally {
      micBusyRef.current = false;
    }
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;

    audioEngine.notifyTypingActivity(1200);
    audioEngine.unlockAudio();
    const commandText = inputText.trim();
    setUserTranscript(commandText);
    setHudTranscript("Thinking & Executing...");
    setInputText("");

    const curCtx =
      (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__) || {};
    dispatchTurnWithVoiceFallback(commandText, curCtx, "chat");
  };

  const stopCodeLive = () => {
    if (runAbortRef.current) {
      runAbortRef.current.abort();
      runAbortRef.current = null;
    }
    isRunningCodeRef.current = false;
    setIsRunningCode(false);
    setCompileError("");
    compileOutputRef.current = "⏹ Execution stopped.";
    setCompileOutput("⏹ Execution stopped.");
  };

  // Backend-routed code executor (/api/compile)
  const runCodeLive = async (
    codeOverride?: string,
    langOverride?: string,
    stdinOverride?: string
  ): Promise<{ ok: boolean; output: string; stderr: string; engine: string; stopped?: boolean }> => {
    const targetCode = typeof codeOverride === "string" ? codeOverride : editableCodeRef.current;
    const targetLang = normalizeLanguage(langOverride || codeTaskRef.current?.language || "python");
    const targetStdin = typeof stdinOverride === "string" ? stdinOverride : stdinInputRef.current;
    if (!targetCode.trim()) {
      const emptyMsg = "No code to execute.";
      compileOutputRef.current = emptyMsg;
      setCompileOutput(emptyMsg);
      setCompileError(emptyMsg);
      return { ok: false, output: emptyMsg, stderr: "", engine: "none" };
    }

    if (runAbortRef.current) {
      runAbortRef.current.abort();
    }
    const controller = new AbortController();
    runAbortRef.current = controller;

    isRunningCodeRef.current = true;
    setIsRunningCode(true);
    setCompileError("");
    compileOutputRef.current = "Running...";
    setCompileOutput("Running...");

    try {
      const res = await runCodeWithParallelFallback({
        apiBase: API_BASE,
        language: targetLang,
        code: targetCode,
        stdin: targetStdin,
        title: codeTaskRef.current?.title || "Live Program",
        signal: controller.signal,
        fallbackDelayMs: 3400,
      });

      if (res.stopped) {
        setCompileError("");
        compileOutputRef.current = "⏹ Execution stopped.";
        setCompileOutput("⏹ Execution stopped.");
        return { ok: false, stopped: true, output: "Execution stopped.", stderr: "", engine: "aborted" };
      }

      compileOutputRef.current = res.output;
      setCompileOutput(res.output);
      setCompileError(res.error || (!res.ok ? res.stderr || res.output : ""));

      return {
        ok: res.ok,
        output: res.output,
        stderr: res.stderr,
        engine: res.engine,
      };
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
      }
      isRunningCodeRef.current = false;
      setIsRunningCode(false);
    }
  };
  runCodeLiveRef.current = (code: string, lang: string) => {
    void runCodeLive(code, lang);
  };

  useEffect(() => {
    const syncCompilerCtx = (
      open: boolean,
      lang: string,
      codeStr: string,
      lastErr = "",
      lastOk?: boolean
    ) => {
      if (typeof window === "undefined") return;
      const prev = (window as any).__DAS_PAGE_CONTEXT__ || {};
      const next = {
        ...prev,
        compilerOpen: open,
        compilerLanguage: lang,
        compilerLines: codeStr ? codeStr.split(/\r?\n/).length : 0,
        compilerError: lastErr ? lastErr.slice(0, 180) : "",
        ...(lastOk !== undefined ? { compilerLastOk: lastOk } : {}),
      };
      (window as any).__DAS_PAGE_CONTEXT__ = next;
      window.dispatchEvent(new CustomEvent("das:page-context", { detail: next }));
    };

    codingStudioController.registerHandler(async (args: CodingStudioActionArgs) => {
      const action = normalizeCodingAction(args.action);
      const currentTask = codeTaskRef.current;
      const prevLang = normalizeLanguage(currentTask?.language || "python");
      let targetLang = normalizeLanguage(args.language || prevLang);
      if (action === "next_language") {
        targetLang = getAdjacentLanguage(prevLang, 1).id;
      } else if (action === "prev_language") {
        targetLang = getAdjacentLanguage(prevLang, -1).id;
      }
      const spec = getLanguageSpec(targetLang);

      if (action === "close") {
        stopCodeLive();
        codeTaskRef.current = null;
        setCodeTask(null);
        syncCompilerCtx(false, prevLang, editableCodeRef.current || "", "");
        return { ok: true, action: "close", closed: true, message: "Closed Coding Studio." };
      }

      if (action === "stop_code") {
        stopCodeLive();
        return {
          ok: true,
          action: "stop_code",
          stopped: true,
          language: targetLang,
          output: "Execution stopped.",
        };
      }

      if (action === "read_code" || action === "get_output" || action === "explain_code") {
        const curCode = editableCodeRef.current || "";
        return {
          ok: true,
          action,
          is_open: Boolean(codeTaskRef.current),
          language: currentTask?.language || targetLang,
          title: currentTask?.title || spec.extension,
          code: curCode,
          numbered_code: formatNumberedCode(curCode),
          line_count: curCode ? curCode.split(/\r?\n/).length : 0,
          output: compileOutputRef.current || "",
          stderr: compileErrorRef.current || "",
          compile_error: compileErrorRef.current || "",
          is_running: isRunningCodeRef.current,
          ...(action === "explain_code"
            ? {
              instruction:
                "Walk the user clearly through this exact code line-by-line, explain its real-world logic, time/space complexity, and point out any real bug or compiler error in stderr honestly.",
            }
            : {}),
        };
      }

      let nextCode = editableCodeRef.current;
      let nextTitle = args.program_title || currentTask?.title || `${spec.label} Workspace`;
      let nextExplanation =
        args.logic_explanation !== undefined ? args.logic_explanation : currentTask?.explanation || "";

      if (action === "open") {
        if (!nextCode.trim() || (args.language && prevLang !== targetLang)) {
          nextCode = args.source_code ?? spec.starter;
          nextTitle = args.program_title || `${spec.label} Workspace`;
        } else if (args.source_code) {
          nextCode = args.source_code;
        }
      } else if (action === "switch_language" || action === "next_language" || action === "prev_language") {
        setCompileError("");
        compileErrorRef.current = "";
        nextCode = args.source_code !== undefined ? String(args.source_code) : spec.starter;
        nextTitle = args.program_title || `${spec.label} Workspace`;
      } else if (action === "write_code") {
        // Prevent cross-language append corruption (e.g. appending C code onto Python)
        const switchedLang = Boolean(args.language && prevLang !== targetLang);
        const safeArgs = switchedLang ? { ...args, mode: "replace" } : args;
        nextCode = applyCodeEdit(switchedLang ? "" : nextCode, safeArgs);
        if (switchedLang && !args.program_title) {
          nextTitle = `${spec.label} Workspace`;
        }
      } else if (action === "delete_code") {
        nextCode = applyCodeDelete(nextCode, args);
        if (!nextCode.trim()) {
          setCompileError("");
          compileErrorRef.current = "";
          compileOutputRef.current = "Editor cleared.";
          setCompileOutput("Editor cleared.");
        }
      }

      const nextTask: CodeTaskPayload = {
        language: targetLang,
        title: nextTitle,
        code: nextCode,
        explanation: nextExplanation,
      };
      codeTaskRef.current = nextTask;
      editableCodeRef.current = nextCode;
      setCodeTask(nextTask);
      setEditableCode(nextCode);

      if (args.stdin !== undefined) {
        stdinInputRef.current = String(args.stdin);
        setStdinInput(String(args.stdin));
      }

      const shouldRun =
        action === "run_code" ||
        (action === "write_code" && args.auto_run !== false && Boolean(nextCode.trim())) ||
        ((action === "switch_language" || action === "next_language" || action === "prev_language" || action === "open") &&
          args.auto_run === true &&
          Boolean(nextCode.trim()));

      if (action === "write_code" || action === "open" || action === "switch_language" || action === "next_language" || action === "prev_language") {
        window.setTimeout(() => {
          presenterEngine.spotlightSelector("#coding-studio-editor", `${spec.label} Code Editor`, false);
        }, 180);
      }

      let runResult: { ok: boolean; output: string; stderr: string; engine: string; stopped?: boolean } | null = null;
      if (shouldRun) {
        runResult = await runCodeLive(nextCode, targetLang, args.stdin);
        window.setTimeout(() => {
          presenterEngine.spotlightSelector("#coding-studio-output", `${spec.label} Live Output`, false);
        }, 120);
      }

      const finalErr = runResult ? (runResult.ok ? "" : runResult.stderr || runResult.output) : compileErrorRef.current;
      syncCompilerCtx(true, targetLang, nextCode, finalErr, runResult ? runResult.ok : undefined);

      return {
        ok: runResult ? runResult.ok : true,
        action,
        language: targetLang,
        language_label: spec.label,
        title: nextTitle,
        code: nextCode,
        numbered_code: formatNumberedCode(nextCode),
        line_count: nextCode ? nextCode.split(/\r?\n/).length : 0,
        output: runResult ? runResult.output : compileOutputRef.current,
        stderr: runResult ? runResult.stderr : compileErrorRef.current,
        compile_error: finalErr,
        engine: runResult ? runResult.engine : "studio",
        stopped: Boolean(runResult?.stopped),
      };
    });
    return () => {
      codingStudioController.registerHandler(null);
    };
  }, []);

  // 1. Keep outer wrapper + container identical across auth transitions so Home never unmounts mid-login
  const hasUser = typeof window !== "undefined" && Boolean(localStorage.getItem("pathfinder_user"));
  const showAgent = isAuthenticated || hasUser;

  useEffect(() => {
    const SPEAKING_OFF_DEBOUNCE_MS = 400;
    const unsubscribe = audioEngine.onSpeakingStateChange((speaking) => {
      if (speaking) {
        if (speakingOffTimerRef.current !== null) {
          window.clearTimeout(speakingOffTimerRef.current);
          speakingOffTimerRef.current = null;
        }
        setIsSpeaking(true);
        if (resolveInitialDasLayout() === "background" && !userToggledStageRef.current) {
          setHudCollapsed(false);
        }
      } else {
        if (speakingOffTimerRef.current !== null) {
          window.clearTimeout(speakingOffTimerRef.current);
        }
        speakingOffTimerRef.current = window.setTimeout(() => {
          speakingOffTimerRef.current = null;
          setIsSpeaking(false);
        }, SPEAKING_OFF_DEBOUNCE_MS);
      }
    });
    const unsubExec = dasSocket.onExecutionStateChange((executing) => {
      setIsExecutingTool(executing);
    });
    return () => {
      if (speakingOffTimerRef.current !== null) {
        window.clearTimeout(speakingOffTimerRef.current);
        speakingOffTimerRef.current = null;
      }
      unsubscribe();
      unsubExec();
    };
  }, []);

  // Automatically stop offline SpeechRecognition fallback if live WebSocket connects
  useEffect(() => {
    if (connected) {
      stopParallelSpeechRec();
    }
  }, [connected]);

  const agentStage: "idle" | "listening" | "executing" | "speaking" = isSpeaking
    ? "speaking"
    : isExecutingTool
      ? "executing"
      : micActive
        ? "listening"
        : "idle";

  // Keep DAS bottom chat box stable across slide switches — only collapse/expand when the user clicks Hide/Show
  useEffect(() => {
    prevActiveTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    if (typeof window === "undefined" || activeLayout !== "docked") return;
    const onResize = () => {
      if (!userToggledStageRef.current) {
        setHudCollapsed(window.innerWidth < 1280);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [activeLayout]);

  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFocusMode(false);
        window.dispatchEvent(new CustomEvent("das-toggle-focus", { detail: { focus: false } }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dockedOpen = activeLayout === "docked" && showAgent && !hudCollapsed && !focusMode;
    document.documentElement.dataset.dasStage = dockedOpen ? "open" : "collapsed";
    document.documentElement.dataset.dasLayout = activeLayout;
    window.dispatchEvent(
      new CustomEvent("das-stage-layout", {
        detail: { dockedOpen, focusMode, isSpeaking, layoutMode: activeLayout },
      })
    );
  }, [activeLayout, showAgent, hudCollapsed, focusMode, isSpeaking]);

  useEffect(() => {
    const compactEl = compactTranscriptRef.current;
    if (compactEl) {
      const mountedFresh = prevCompactNodeRef.current !== compactEl;
      prevCompactNodeRef.current = compactEl;
      if (mountedFresh) compactStickBottomRef.current = true;
      if (compactStickBottomRef.current) {
        compactEl.scrollTop = compactEl.scrollHeight;
      }
    } else {
      prevCompactNodeRef.current = null;
    }

    const dockedEl = dockedTranscriptRef.current;
    if (dockedEl) {
      const mountedFresh = prevDockedNodeRef.current !== dockedEl;
      prevDockedNodeRef.current = dockedEl;
      if (mountedFresh) dockedStickBottomRef.current = true;
      if (dockedStickBottomRef.current) {
        dockedEl.scrollTop = dockedEl.scrollHeight;
      }
    } else {
      prevDockedNodeRef.current = null;
    }
  }, [transcript, userTranscript, hudHistory, showAgent, activeLayout, hudCollapsed, focusMode]);

  // Live voice turns never pass through the typed dispatch path: when a new utterance starts, record the
  // previous You/DAS pair so the HUD history also covers voice conversations.
  useEffect(() => {
    const prevUser = lastHudUserRef.current;
    const nextUser = userTranscript.trim();
    const isNewUtterance =
      Boolean(prevUser && nextUser) && !nextUser.startsWith(prevUser) && !prevUser.startsWith(nextUser);
    if (isNewUtterance) {
      // The DAS text still on screen is the reply to the previous utterance.
      const reply = (transcriptRef.current || "").trim();
      const recent = chatHistoryRef.current.slice(-4).map((t) => t.content);
      const additions: HudTurn[] = [];
      if (!recent.includes(prevUser)) additions.push({ role: "user", content: prevUser });
      if (reply && !recent.includes(reply) && !HUD_TRANSIENT_RX.test(reply)) {
        additions.push({ role: "assistant", content: reply, source: transcriptSourceRef.current });
      }
      if (additions.length > 0) {
        const hist = chatHistoryRef.current;
        // A typed turn may already have recorded the new utterance: keep the earlier pair before it.
        const splitAt = hist.length > 0 && hist[hist.length - 1].content === nextUser ? hist.length - 1 : hist.length;
        chatHistoryRef.current = [...hist.slice(0, splitAt), ...additions, ...hist.slice(splitAt)].slice(-12);
        syncHudHistory();
      }
    }
    if (nextUser) lastHudUserRef.current = nextUser;
  }, [userTranscript]);

  const earlierHudTurns = getEarlierHudTurns(hudHistory, userTranscript, transcript);

  const renderHudChat = (
    boxRef: React.RefObject<HTMLDivElement | null>,
    stickRef: React.MutableRefObject<boolean>,
    maxHeightClass: string
  ) =>
    earlierHudTurns.length > 0 || userTranscript || transcript ? (
      <div
        ref={boxRef}
        onScroll={(e) => handleTranscriptScroll(e.currentTarget, stickRef)}
        data-testid="das-hud-history"
        aria-label="DAS conversation"
        className={`flex flex-col gap-1 rounded-xl px-2.5 py-1.5 ${maxHeightClass} overflow-y-auto das-scrollbar border border-white/[0.08] bg-[#121216] leading-snug text-[#E4E4E7] ${focusMode ? "text-xs sm:text-sm" : "text-xs"}`}
      >
        {earlierHudTurns.map((turn, i) => (
          <div key={`${i}-${turn.role}`} className="whitespace-pre-wrap">
            {turn.role === "assistant" && turn.source === "fallback" && (
              <div className="mb-1 inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span>Fallback reply — live AI temporarily unavailable</span>
              </div>
            )}
            <div>
              <span className="font-semibold">{turn.role === "user" ? "You" : "DAS"}:</span> {turn.content}
            </div>
          </div>
        ))}
        {userTranscript && (
          <div className="whitespace-pre-wrap">
            <span className="font-semibold">You:</span> {userTranscript}
          </div>
        )}
        {transcript && (
          <div className="whitespace-pre-wrap">
            {transcriptSource === "fallback" && (
              <div className="mb-1 inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span>Fallback reply — live AI temporarily unavailable</span>
              </div>
            )}
            <div>
              <span className="font-semibold">DAS:</span> {transcript}
            </div>
          </div>
        )}
      </div>
    ) : null;



  const bgFaceOpacityClass = focusMode
    ? "opacity-100"
    : hudCollapsed
      ? "opacity-0"
      : isSpeaking || micActive
        ? "opacity-70"
        : "opacity-[0.28]";
  const faceInCorner = facePlacement === "corner" && !focusMode;
  const bgFaceTransformClass = hudCollapsed && !focusMode
    ? "translate-x-0 translate-y-2 scale-95"
    : "translate-x-0 translate-y-0 scale-100";

  return (
    <div className={showAgent ? "relative min-h-screen bg-transparent text-white overflow-x-hidden" : "relative min-h-screen bg-transparent"}>
      {/* Route Viewport Container (each page renders its own semantic main landmark) */}
      <div className="relative z-10 min-h-screen bg-transparent">{children}</div>

      {showAgent && (
        <>
          {/* DAS Live Multi-Language Code & Compiler Studio Drawer */}
          {codeTask && (
            <div
              data-das-ignore="true"
              className={`fixed top-[128px] left-2 right-2 sm:left-auto sm:top-[132px] z-50 sm:w-[min(450px,40vw)] max-w-md max-h-[calc(100vh-196px)] overflow-y-auto bg-[#09090B]/95 backdrop-blur-md border border-white/[0.12] rounded-2xl shadow-2xl p-3 sm:p-4 flex flex-col gap-3 ${activeLayout === "docked" && !hudCollapsed && !focusMode
                ? "sm:right-6 xl:right-[384px] 2xl:right-[424px]"
                : "sm:right-4"
                }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <select
                    id="coding-studio-language"
                    name="codingStudioLanguage"
                    value={normalizeLanguage(codeTask.language)}
                    onChange={(e) => {
                      const nextLang = normalizeLanguage(e.target.value);
                      void codingStudioController.execute({
                        action: "switch_language",
                        language: nextLang,
                      });
                    }}
                    aria-label="Select Programming Language"
                    className="text-xs font-mono font-semibold uppercase px-2.5 py-1 rounded-lg bg-[#141419] border border-white/[0.12] text-[#FAFAFA] focus:outline-none cursor-pointer"
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.id} value={lang.id} className="bg-[#09090B] text-[#FAFAFA]">
                        {lang.label}
                      </option>
                    ))}
                  </select>
                  <span className="font-semibold text-[#FAFAFA] text-sm truncate max-w-[200px]">
                    {codeTask.title}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-[#141419] border border-white/[0.08] text-[#A1A1AA] font-mono tabular-nums">
                    {editableCode ? editableCode.split(/\r?\n/).length : 0} lines
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(editableCode)
                        .then(() => {
                          toast.success("Code copied to clipboard!");
                        })
                        .catch((err) => { logDebug("AgentLayout", err); });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
                  >
                    <Copy className="h-3 w-3 text-[#A1A1AA]" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void codingStudioController.execute({ action: "delete_code" });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
                    title="Clear / Delete All Code"
                  >
                    <Trash2 className="h-3 w-3 text-[#A1A1AA]" />
                    <span>Clear</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void codingStudioController.execute({ action: "close" });
                      setHudTranscript(`Back on your dashboard, ${getUserRole()}.`);
                    }}
                    className="inline-flex items-center justify-center p-1.5 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
                    title="Close Compiler Studio"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {codeTask.explanation && (
                <div className="bg-[#0D0D11] border border-white/[0.08] rounded-xl p-3 text-xs text-[#E4E4E7] whitespace-pre-wrap max-h-36 overflow-y-auto">
                  <span className="font-semibold text-[#FAFAFA] inline-flex items-center gap-1.5 mb-1">
                    <Terminal className="h-3.5 w-3.5 text-[#A1A1AA]" />
                    <span>Logic, Structure & Walkthrough:</span>
                  </span>
                  <div className="leading-relaxed text-[#A1A1AA]">{codeTask.explanation}</div>
                </div>
              )}

              <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-1.5">
                Do not paste secrets, API keys, or personal data — code is executed via the backend remote sandbox.
              </p>

              <textarea
                id="coding-studio-editor"
                name="codingStudioEditor"
                aria-label="Source Code Editor"
                value={editableCode}
                onChange={(e) => {
                  editableCodeRef.current = e.target.value;
                  setEditableCode(e.target.value);
                }}
                rows={10}
                spellCheck={false}
                className="w-full bg-[#0D0D11] border border-white/[0.1] rounded-xl p-3 font-mono text-xs text-[#FAFAFA] focus:outline-none focus:border-white/30 selection:bg-white/20"
              />

              <div className="flex items-center gap-2">
                <input
                  id="coding-studio-stdin"
                  name="codingStudioStdin"
                  type="text"
                  value={stdinInput}
                  onChange={(e) => {
                    stdinInputRef.current = e.target.value;
                    setStdinInput(e.target.value);
                  }}
                  placeholder="Optional program input (stdin)..."
                  className="flex-1 bg-[#0D0D11] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs text-[#FAFAFA] placeholder-[#8A8A92] focus:outline-none focus:border-white/30"
                />
                {isRunningCode && (
                  <button
                    type="button"
                    onClick={stopCodeLive}
                    className="px-3.5 py-1.5 bg-[#27272A] hover:bg-[#3F3F46] text-[#FAFAFA] font-semibold rounded-lg text-xs transition cursor-pointer flex items-center gap-1.5 border border-white/[0.18]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void runCodeLive();
                  }}
                  disabled={isRunningCode}
                  className={`px-4 py-1.5 font-semibold rounded-lg text-xs transition cursor-pointer flex items-center gap-1.5 border ${isRunningCode
                    ? "bg-[#18181D] border-white/[0.1] text-[#A1A1AA] cursor-not-allowed"
                    : "bg-[#FAFAFA] hover:bg-white border-white text-[#09090B]"
                    }`}
                >
                  {isRunningCode ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3 fill-current" />
                  )}
                  <span>{isRunningCode ? `Running... (${runElapsedSec}s)` : "Run Code"}</span>
                </button>
              </div>

              <div
                id="coding-studio-output"
                role="status"
                aria-live="polite"
                className={`bg-[#0D0D11] border rounded-xl p-3 font-mono text-xs max-h-40 overflow-y-auto whitespace-pre-wrap ${!isRunningCode && compileError
                  ? "border-red-500/40 text-red-400"
                  : "border-white/[0.08] text-[#D4D4D8]"
                  }`}
              >
                {isRunningCode ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 text-[#FAFAFA]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FAFAFA] shrink-0" />
                      <span>Running... ({runElapsedSec}s)</span>
                    </div>
                    {runElapsedSec > 15 && (
                      <div className="text-[11px] text-amber-300">
                        Backend is waking up, this can take up to a minute on the first run
                      </div>
                    )}
                  </div>
                ) : compileError ? (
                  <div className="flex items-start gap-2 text-red-400">
                    <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-red-400" />
                    <span>{compileError}</span>
                  </div>
                ) : (
                  compileOutput || "Output terminal ready. Click Run Code or tell DAS to run."
                )}
              </div>
            </div>
          )}

          {/* DAS Agent Layout Switch: "background" (Hero Backdrop + Speaking Spotlight) vs "docked" */}
          {activeLayout === "background" ? (
            <>
              {focusMode && (
                <div
                  onClick={() => {
                    setFocusMode(false);
                    window.dispatchEvent(
                      new CustomEvent("das-toggle-focus", { detail: { focus: false } })
                    );
                  }}
                  className="fixed inset-0 z-30 bg-black/75 backdrop-blur-[2px]"
                  aria-hidden="true"
                />
              )}

              {/* 3D Face (Singleton Canvas): small docked corner box by default; full-viewport backdrop in focus mode or ?dasLayout=background */}
              <div
                data-das-layout="background"
                data-hero-stage={faceInCorner ? "corner" : "ambient"}
                data-state={agentStage}
                data-focus-mode={focusMode ? "true" : "false"}
                className={
                  faceInCorner
                    ? "fixed bottom-32 right-3 lg:bottom-4 lg:right-4 z-[35] h-[140px] w-[140px] sm:h-[220px] sm:w-[220px] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#09090B]/90 shadow-2xl transition-opacity duration-300"
                    : `fixed inset-0 pointer-events-none transition-[opacity,transform] duration-500 ease-out ${bgFaceTransformClass} ${focusMode ? "z-40 opacity-100" : `z-[1] ${bgFaceOpacityClass}`
                    }`
                }
              >
                <AvatarBoundary>
                  <Avatar3D
                    state={agentStage === "executing" ? "thinking" : agentStage}
                    isListening={agentStage === "listening"}
                    style={{
                      position: "relative",
                      inset: "auto",
                      width: "100%",
                      height: "100%",
                      zIndex: 1,
                    }}
                  />
                </AvatarBoundary>
              </div>

              {hudCollapsed && !focusMode ? (
                <div
                  id="das-hud-collapsed-pill"
                  data-das-ignore="true"
                  className="fixed bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#09090B]/95 backdrop-blur-md px-3.5 py-1.5 shadow-2xl transition-colors duration-200"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${connected ? "bg-[#FAFAFA] animate-pulse" : "bg-[#8A8A92]"
                      }`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      userToggledStageRef.current = true;
                      setHudCollapsed(false);
                    }}
                    aria-label="Open DAS AI bar"
                    title="Expand DAS AI controls"
                    className="text-xs font-semibold tracking-wide text-[#FAFAFA] hover:text-white transition cursor-pointer flex items-center gap-1.5 px-1"
                  >
                    <ChevronUp className="h-3.5 w-3.5 text-[#A1A1AA]" />
                    <span>DAS AI</span>
                    {agentStage !== "idle" && (
                      <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-white/[0.1] border border-white/[0.18] text-[#FAFAFA]">
                        {agentStage === "speaking" ? "Speaking" : agentStage === "executing" ? "Executing" : "Listening"}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFocusMode(true);
                      window.dispatchEvent(
                        new CustomEvent("das-toggle-focus", { detail: { focus: true } })
                      );
                    }}
                    className="px-2 py-0.5 rounded-full text-[10px] font-medium border border-white/[0.12] bg-[#141419] text-[#D4D4D8] hover:text-[#FAFAFA] transition cursor-pointer"
                    title="Focus on DAS 3D Mentor"
                  >
                    Focus
                  </button>
                  <button
                    type="button"
                    onClick={toggleMic}
                    aria-label={micActive ? "Mute microphone" : "Speak to DAS"}
                    title={micActive ? "Mute mic" : "Speak to DAS"}
                    className={`h-6 w-6 rounded-full flex items-center justify-center border transition cursor-pointer ${micActive
                      ? "bg-[#FAFAFA] border-white text-[#09090B]"
                      : "bg-[#141419] border-white/[0.12] text-[#FAFAFA] hover:bg-[#1E1E26]"
                      }`}
                  >
                    {micActive ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Mic className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ) : (
                <div
                  id="das-bottom-hud"
                  data-das-ignore="true"
                  data-state={agentStage}
                  className={`fixed bottom-3 left-1/2 -translate-x-1/2 z-[130] w-[94%] sm:w-[84%] max-w-lg rounded-2xl border bg-[#09090B]/95 backdrop-blur-md px-3 py-1.5 shadow-2xl flex flex-col gap-1 transition-colors duration-200 ${isSpeaking ? "border-white/[0.24]" : "border-white/[0.12]"
                    }`}
                >
                  <div className="flex items-center justify-between text-[11px] px-0.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 rounded-full ${connected ? "bg-[#FAFAFA] animate-pulse" : "bg-[#8A8A92]"
                          }`}
                      />
                      <span className="font-semibold tracking-wider text-[#FAFAFA]">DAS AI</span>
                      <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-medium border border-white/[0.1] bg-[#141419] text-[#D4D4D8]">
                        {agentStage === "speaking"
                          ? "SPEAKING"
                          : agentStage === "executing"
                            ? "EXECUTING"
                            : agentStage === "listening"
                              ? "LISTENING"
                              : connected
                                ? "ONLINE"
                                : "CONNECTING"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (codeTask) {
                            void codingStudioController.execute({ action: "close" });
                          } else {
                            void codingStudioController.execute({ action: "open", language: "python" });
                          }
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border transition cursor-pointer ${codeTask
                          ? "bg-[#1E1E26] border-white/[0.32] text-[#FAFAFA]"
                          : "bg-[#141419] border-white/[0.1] text-[#D4D4D8] hover:border-white/[0.2] hover:text-[#FAFAFA]"
                          }`}
                        title="Open DAS Voice-Controlled Code Scratchpad (11 languages)"
                      >
                        <Code2 className="h-3 w-3 text-[#A1A1AA]" />
                        <span>Code</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !focusMode;
                          setFocusMode(next);
                          window.dispatchEvent(
                            new CustomEvent("das-toggle-focus", { detail: { focus: next } })
                          );
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium border border-white/[0.12] bg-[#141419] text-[#FAFAFA] hover:border-white/[0.28] transition cursor-pointer"
                        title={focusMode ? "Exit Focus Mode (Esc)" : "Spotlight DAS 3D Face"}
                      >
                        <span>{focusMode ? "Exit Focus (Esc)" : "Focus"}</span>
                      </button>
                      {!focusMode && (
                        <button
                          type="button"
                          onClick={() => {
                            userToggledStageRef.current = true;
                            setHudCollapsed(true);
                          }}
                          aria-label="Hide DAS panel"
                          title="Minimize DAS bar"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border border-white/[0.1] bg-[#141419] text-[#D4D4D8] hover:text-[#FAFAFA] hover:border-white/[0.2] transition cursor-pointer"
                        >
                          <ChevronDown className="h-3 w-3 text-[#A1A1AA]" />
                          <span>Hide</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {renderHudChat(compactTranscriptRef, compactStickBottomRef, "max-h-28")}

                  {micActive && (
                    <div className="flex items-center justify-between px-2.5 py-1 rounded-xl text-[11px] border border-white/[0.08] bg-[#121216]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#FAFAFA] shrink-0">
                          {micSilentWarning ? (
                            <>
                              <AlertCircle className="h-3.5 w-3.5 text-[#D4D4D8]" />
                              <span>NO MIC SIGNAL</span>
                            </>
                          ) : (
                            <>
                              <AudioLines className="h-3.5 w-3.5 text-[#FAFAFA]" />
                              <span>MIC LIVE</span>
                            </>
                          )}
                        </span>
                        <div className="w-16 h-1.5 rounded-full bg-black/60 overflow-hidden shrink-0">
                          <div
                            ref={micBarRef}
                            className="h-full bg-[#FAFAFA] transition-[width] duration-75"
                            style={{ width: "4%" }}
                          />
                        </div>
                        <span className="text-[10px] text-[#A1A1AA] truncate">
                          {micSilentWarning
                            ? micHealthHint || "Voice faint or muted — raise volume or check earphones"
                            : activeMicLabel || "Capturing 16kHz PCM"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={toggleMic}
                        className="text-[10px] text-[#FAFAFA] hover:text-[#D4D4D8] font-semibold ml-2 cursor-pointer shrink-0"
                      >
                        Mute
                      </button>
                    </div>
                  )}

                  <form onSubmit={handleSendText} autoComplete="off" className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={toggleMic}
                      className={`px-2.5 py-1.5 rounded-xl font-medium text-[11px] transition cursor-pointer flex items-center gap-1.5 border shrink-0 ${micActive
                        ? "bg-[#1C1C24] border-white/[0.28] text-[#FAFAFA]"
                        : "bg-[#141419] border-white/[0.12] text-[#FAFAFA] hover:bg-[#1E1E26]"
                        }`}
                      title={micActive ? "Click to Mute Microphone" : "Click to Speak"}
                    >
                      {micActive ? (
                        <>
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FAFAFA] opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#FAFAFA]"></span>
                          </span>
                          <span>Listening...</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-3.5 w-3.5 text-[#D4D4D8]" />
                          <span>Speak</span>
                        </>
                      )}
                    </button>

                    <input
                      id="das-command-input"
                      name="dasCommand"
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={inputText}
                      onFocus={() => dasSocket.warmup()}
                      onChange={(e) => {
                        audioEngine.notifyTypingActivity(850);
                        dasSocket.warmup();
                        setInputText(e.target.value);
                      }}
                      placeholder="Ask DAS anything..."
                      className="min-w-[100px] flex-1 rounded-xl px-2.5 py-1.5 text-xs text-[#FAFAFA] placeholder-[#8A8A92] focus:outline-none border border-white/[0.1] bg-[#121216] focus:border-white/[0.28]"
                    />

                    <button
                      type="button"
                      onClick={() => {
                        if (userTranscript) {
                          const cleaned = userTranscript.replace(/^(?:🎤\s*)?You:\s*/i, "").trim();
                          setInputText(cleaned);
                          toast.info("Previous command loaded for editing!");
                        }
                        const inputEl = document.getElementById("das-command-input") as HTMLInputElement;
                        inputEl?.focus();
                        inputEl?.select();
                      }}
                      aria-label="Edit previous command"
                      className="px-2 py-1.5 rounded-xl text-[11px] font-medium transition cursor-pointer border border-white/[0.12] bg-[#141419] hover:bg-[#1E1E26] flex items-center gap-1 text-[#FAFAFA] shrink-0"
                      title="Edit / Recall Previous Query"
                    >
                      <PenLine className="h-3 w-3 text-[#D4D4D8]" />
                    </button>

                    <button
                      type="submit"
                      aria-label="Send message to DAS"
                      className="px-3 py-1.5 rounded-xl text-[11px] font-semibold text-[#09090B] bg-[#FAFAFA] hover:bg-white transition cursor-pointer inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Send</span>
                      <SendHorizontal className="h-3 w-3" />
                    </button>
                  </form>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Focus Mode Dimmed Backdrop */}
              {focusMode && (
                <div
                  onClick={() => {
                    setFocusMode(false);
                    window.dispatchEvent(new CustomEvent("das-toggle-focus", { detail: { focus: false } }));
                  }}
                  className="fixed inset-0 z-40 bg-black/82 backdrop-blur-sm"
                  aria-hidden="true"
                />
              )}

              {/* Full-Height Docked DAS Stage (xl: 1280px+ sticky right stage, <xl collapsible drawer, Focus Mode centered) */}
              <aside
                aria-label="DAS 3D Voice Mentor Stage"
                data-das-ignore="true"
                data-state={agentStage}
                className={`das-stage flex flex-col overflow-hidden rounded-2xl border bg-[#07070A] transition-[transform,opacity,border-color] duration-200 ${focusMode
                  ? "fixed inset-x-3 sm:inset-x-[6vw] lg:inset-x-[10vw] top-[76px] bottom-4 z-50 border-white/[0.18] shadow-[0_32px_96px_rgba(0,0,0,0.92)]"
                  : `fixed top-[124px] right-4 bottom-4 w-[min(380px,calc(100vw-24px))] xl:w-[360px] 2xl:w-[400px] border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.78)] ${hudCollapsed
                    ? "z-40 translate-x-[calc(100%+32px)] opacity-0 pointer-events-none"
                    : "z-40 xl:z-30 translate-x-0 opacity-100 pointer-events-auto"
                  }`
                  }`}
              >
                {/* Top Stage Controls Bar */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0B0B10] px-3 py-2 text-[11px]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${connected ? "bg-[#FAFAFA] animate-pulse" : "bg-[#8A8A92]"
                        }`}
                    />
                    <span className="font-semibold tracking-wider text-[#FAFAFA]">DAS AI</span>
                    <span className="hidden sm:inline-block px-1.5 py-0.5 rounded text-[11px] font-mono font-medium border border-white/[0.1] bg-[#141419] text-[#D4D4D8]">
                      {agentStage === "speaking"
                        ? "SPEAKING"
                        : agentStage === "executing"
                          ? "EXECUTING"
                          : agentStage === "listening"
                            ? "LISTENING"
                            : connected
                              ? "ONLINE"
                              : "CONNECTING"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (codeTask) {
                          void codingStudioController.execute({ action: "close" });
                        } else {
                          void codingStudioController.execute({ action: "open", language: "python" });
                        }
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border transition cursor-pointer ${codeTask
                        ? "bg-[#1E1E26] border-white/[0.32] text-[#FAFAFA]"
                        : "bg-[#141419] border-white/[0.1] text-[#D4D4D8] hover:border-white/[0.2] hover:text-[#FAFAFA]"
                        }`}
                      title="Open DAS Voice-Controlled Code Scratchpad (11 languages)"
                    >
                      <Code2 className="h-3 w-3 text-[#A1A1AA]" />
                      <span>Code</span>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const next = !focusMode;
                        setFocusMode(next);
                        if (next) setHudCollapsed(false);
                        window.dispatchEvent(
                          new CustomEvent("das-toggle-focus", { detail: { focus: next } })
                        );
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium border border-white/[0.12] bg-[#141419] text-[#FAFAFA] hover:border-white/[0.28] transition cursor-pointer"
                      title={focusMode ? "Exit Focus Mode (Esc)" : "Expand DAS 3D Stage"}
                    >
                      <span>{focusMode ? "Exit Focus (Esc)" : "Focus"}</span>
                    </button>

                    {!focusMode && (
                      <button
                        type="button"
                        onClick={() => {
                          userToggledStageRef.current = true;
                          setHudCollapsed(true);
                        }}
                        aria-label="Hide DAS stage"
                        title="Collapse DAS stage"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border border-white/[0.1] bg-[#141419] text-[#D4D4D8] hover:text-[#FAFAFA] hover:border-white/[0.2] transition cursor-pointer"
                      >
                        <ChevronDown className="h-3 w-3 text-[#A1A1AA]" />
                        <span>Hide</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Dedicated 3D Face Viewport (Singleton Canvas — Never Unmounted) */}
                <div className="relative flex-1 min-h-[240px] w-full overflow-hidden bg-[radial-gradient(ellipse_at_50%_38%,rgba(30,30,38,0.55)_0%,rgba(6,6,9,0.98)_75%)]">
                  <AvatarBoundary>
                    <Avatar3D
                      state={agentStage === "executing" ? "thinking" : agentStage}
                      isListening={agentStage === "listening"}
                      style={{
                        position: "relative",
                        inset: "auto",
                        width: "100%",
                        height: "100%",
                        zIndex: 1,
                      }}
                    />
                  </AvatarBoundary>

                  {focusMode && transcript && (
                    <div className="pointer-events-none absolute inset-x-4 bottom-4 z-10 flex justify-center">
                      <div className="max-w-2xl rounded-xl border border-white/[0.14] bg-black/80 px-4 py-2.5 text-center text-xs sm:text-sm leading-relaxed text-[#FAFAFA] backdrop-blur-md shadow-lg">
                        {transcript}
                      </div>
                    </div>
                  )}
                </div>

                {/* Docked Chat, Transcripts & Voice Command Bar */}
                <div
                  id="das-bottom-hud"
                  className="shrink-0 border-t border-white/[0.08] bg-[#09090D] px-3 py-2.5 flex flex-col gap-1.5"
                >

                  {renderHudChat(dockedTranscriptRef, dockedStickBottomRef, "max-h-40")}

                  {/* Live Microphone Signal & Warning Bar */}
                  {micActive && (
                    <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[11px] border border-white/[0.08] bg-[#121216]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#FAFAFA] shrink-0">
                          {micSilentWarning ? (
                            <>
                              <AlertCircle className="h-3.5 w-3.5 text-[#D4D4D8]" />
                              <span>NO MIC SIGNAL</span>
                            </>
                          ) : (
                            <>
                              <AudioLines className="h-3.5 w-3.5 text-[#FAFAFA]" />
                              <span>MIC LIVE</span>
                            </>
                          )}
                        </span>
                        <div className="w-16 h-1.5 rounded-full bg-black/60 overflow-hidden shrink-0">
                          <div
                            ref={micBarRef}
                            className="h-full bg-[#FAFAFA] transition-[width] duration-75"
                            style={{ width: "4%" }}
                          />
                        </div>
                        <span className="text-[10px] text-[#A1A1AA] truncate">
                          {micSilentWarning
                            ? micHealthHint || "Voice faint or muted — raise volume or check earphones"
                            : activeMicLabel || "Capturing 16kHz PCM"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={toggleMic}
                        className="text-[10px] text-[#FAFAFA] hover:text-[#D4D4D8] font-semibold ml-2 cursor-pointer shrink-0"
                      >
                        Mute
                      </button>
                    </div>
                  )}

                  {/* Command & Control Bar */}
                  <form onSubmit={handleSendText} autoComplete="off" className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={toggleMic}
                      className={`px-2.5 py-1.5 rounded-xl font-medium text-[11px] transition cursor-pointer flex items-center gap-1.5 border shrink-0 ${micActive
                        ? "bg-[#1C1C24] border-white/[0.28] text-[#FAFAFA]"
                        : "bg-[#141419] border-white/[0.12] text-[#FAFAFA] hover:bg-[#1E1E26]"
                        }`}
                      title={micActive ? "Click to Mute Microphone" : "Click to Speak"}
                    >
                      {micActive ? (
                        <>
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FAFAFA] opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#FAFAFA]"></span>
                          </span>
                          <span>Listening...</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-3.5 w-3.5 text-[#D4D4D8]" />
                          <span>Speak</span>
                        </>
                      )}
                    </button>

                    <input
                      id="das-command-input"
                      name="dasCommand"
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={inputText}
                      onFocus={() => dasSocket.warmup()}
                      onChange={(e) => {
                        audioEngine.notifyTypingActivity(850);
                        dasSocket.warmup();
                        setInputText(e.target.value);
                      }}
                      placeholder="Ask DAS anything..."
                      className="min-w-[100px] flex-1 rounded-xl px-2.5 py-1.5 text-xs text-[#FAFAFA] placeholder-[#8A8A92] focus:outline-none border border-white/[0.1] bg-[#121216] focus:border-white/[0.28]"
                    />

                    <button
                      type="button"
                      onClick={() => {
                        if (userTranscript) {
                          const cleaned = userTranscript.replace(/^(?:🎤\s*)?You:\s*/i, "").trim();
                          setInputText(cleaned);
                          toast.info("Previous command loaded for editing!");
                        }
                        const inputEl = document.getElementById("das-command-input") as HTMLInputElement;
                        inputEl?.focus();
                        inputEl?.select();
                      }}
                      aria-label="Edit previous command"
                      className="px-2 py-1.5 rounded-xl text-[11px] font-medium transition cursor-pointer border border-white/[0.12] bg-[#141419] hover:bg-[#1E1E26] flex items-center gap-1 text-[#FAFAFA] shrink-0"
                      title="Edit / Recall Previous Query"
                    >
                      <PenLine className="h-3 w-3 text-[#D4D4D8]" />
                    </button>

                    <button
                      type="submit"
                      aria-label="Send message to DAS"
                      className="px-3 py-1.5 rounded-xl text-[11px] font-semibold text-[#09090B] bg-[#FAFAFA] hover:bg-white transition cursor-pointer inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Send</span>
                      <SendHorizontal className="h-3 w-3" />
                    </button>
                  </form>
                </div>
              </aside>

              {/* Collapsed Bottom-Right Toggle Pill (never overlaps center code output) */}
              {hudCollapsed && !focusMode && (
                <div
                  id="das-hud-collapsed-pill"
                  data-das-ignore="true"
                  className="fixed bottom-4 right-4 z-40 flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#09090B]/95 backdrop-blur-md px-3.5 py-1.5 shadow-2xl"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${connected ? "bg-[#FAFAFA] animate-pulse" : "bg-[#8A8A92]"
                      }`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      userToggledStageRef.current = true;
                      setHudCollapsed(false);
                    }}
                    aria-label="Open DAS AI stage"
                    title="Show DAS 3D Stage"
                    className="text-xs font-semibold tracking-wide text-[#FAFAFA] hover:text-white transition cursor-pointer flex items-center gap-1.5 px-1"
                  >
                    <ChevronUp className="h-3.5 w-3.5 text-[#A1A1AA]" />
                    <span>DAS AI</span>
                    {micActive && (
                      <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-white/[0.08] border border-white/[0.12] text-[#FAFAFA] animate-pulse">
                        Listening
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={toggleMic}
                    aria-label={micActive ? "Mute microphone" : "Speak to DAS"}
                    title={micActive ? "Mute mic" : "Speak to DAS"}
                    className={`h-6 w-6 rounded-full flex items-center justify-center border transition cursor-pointer ${micActive
                      ? "bg-[#FAFAFA] border-white text-[#09090B]"
                      : "bg-[#141419] border-white/[0.12] text-[#FAFAFA] hover:bg-[#1E1E26]"
                      }`}
                  >
                    {micActive ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Mic className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )
      }
    </div >
  );
};

export default AgentLayout;
