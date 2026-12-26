import { FALLBACK_LIVE_MODEL, PRIMARY_LIVE_MODEL } from "./liveModels";
import { logDebug } from "@/lib/log";
import { apiFetch } from "@/lib/apiClient";
import { audioEngine } from "./audioIO";
import { getJudgeFaqPrompt } from "./judgeFaq";
import { codingStudioController } from "./codingStudioController";
import { presenterEngine } from "./presenterEngine";
import { API_BASE, getToken } from "@/lib/apiClient";
import {
  getRememberedGuestName,
  setRememberedGuestName,
  extractGuestIntroducedName,
} from "@/lib/auth";
import {
  getRecentClientActionReply,
  executeWebsiteControl,
  WebsiteControlArgs,
  navigateToBlueprintOnScreen,
  handleCodeGenerationAndCompiler,
  runTool,
  CodeTaskPayload,
} from "./toolRunner";
import {
  DAS_RECONNECTING_MESSAGE,
  NAV_NOT_REQUESTED,
  dedupeLiveTranscript,
  shouldBlockModelNavigation,
} from "./transcriptUtils";
import { buildDirectScreenContextParts } from "./screenContext";

export type UserHonorificRole = "boss" | "sir" | "madam" | "guest";

const RENDER_WS_URL =
  import.meta.env.VITE_WS_URL ||
  "wss://pathfinder-backend-sg.onrender.com/agent/ws";

const DEFAULT_DIRECT_LIVE_MODELS = [`models/${PRIMARY_LIVE_MODEL}`, `models/${FALLBACK_LIVE_MODEL}`];
const DEFAULT_RENDER_WS_URL = "wss://pathfinder-backend-sg.onrender.com/agent/ws";
const DEFAULT_DIRECT_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const ALLOWED_RENDER_WS_HOSTS = new Set([
  "pathfinder-backend-sg.onrender.com",
  "localhost",
  "127.0.0.1",
]);
const ALLOWED_SOCKET_ROLES = new Set<UserHonorificRole>(["boss", "sir", "madam", "guest"]);

function resolveValidatedRenderWsBase(): string {
  try {
    const parsed = new URL(RENDER_WS_URL);
    const hostname = parsed.hostname.toLowerCase();
    const isLocal = hostname === "localhost" || hostname === "127.0.0.1";
    const isAllowedHost =
      ALLOWED_RENDER_WS_HOSTS.has(hostname) ||
      hostname.endsWith(".onrender.com") ||
      (typeof window !== "undefined" && hostname === window.location.hostname.toLowerCase());
    const validScheme = parsed.protocol === "wss:" || (isLocal && parsed.protocol === "ws:");
    if (validScheme && isAllowedHost) {
      return `${parsed.origin}${parsed.pathname}`;
    }
  } catch {
    // Fall back to verified production endpoint
  }
  return DEFAULT_RENDER_WS_URL;
}

function resolveValidatedDirectWsBase(rawUrl: unknown): string {
  if (typeof rawUrl === "string") {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "wss:" && parsed.hostname.toLowerCase() === "generativelanguage.googleapis.com") {
        return `${parsed.origin}${parsed.pathname}`;
      }
    } catch {
      // Ignore invalid URL and use verified default
    }
  }
  return DEFAULT_DIRECT_LIVE_WS_URL;
}


class DasAgentSocket {
  private ws: WebSocket | null = null;
  private isDirectGoogle = false;
  private preConnectAudioQueue: string[] = [];
  private pendingTexts: string[] = [];
  private currentAgentTranscript = "";
  // Latest user utterance (typed or spoken), used to guard model-initiated slide changes.
  private lastUserUtterance = "";
  private userUtteranceOpen = false;
  private isSpeakingTurn = false;
  private awaitingNextTurn = false;
  public isConnected = false;
  public currentRole: UserHonorificRole = "guest";
  private upstreamGeoBlockedUntil = 0;
  private directLiveFailedUntil = 0;
  private directLiveRetryCount = 0;
  private directLiveModelIndex = 0;
  private activeDirectLiveAttempt: { seq: number; model: string } | null = null;
  private directLiveNextKeyIndex = 0;
  private isFetchingLiveToken = false;
  private liveTokenAbort: AbortController | null = null;
  private pendingSpeakStartCb: (() => void) | null = null;
  private pendingSpeakFailCb: (() => void) | null = null;
  private cancelDeferredSpeechEnd: (() => void) | null = null;
  private verbatimExpectedText: string | null = null;
  private verbatimTurnSeq = 0;
  private edgeUpgradeObservers = new Set<() => void>();

  private noteUserUtterance(chunk: string, finished: boolean) {
    if (!this.userUtteranceOpen) this.lastUserUtterance = "";
    this.lastUserUtterance = `${this.lastUserUtterance}${chunk}`.slice(-400);
    this.userUtteranceOpen = !finished;
  }

  private failPendingSpeakStart() {
    this.pendingSpeakStartCb = null;
    const failCb = this.pendingSpeakFailCb;
    this.pendingSpeakFailCb = null;
    if (failCb) {
      try {
        failCb();
      } catch (err) { logDebug("agentSocket", err); }
    }
  }

  public get isDirectLiveConnected(): boolean {
    return this.isDirectGoogle && this.isSocketConnected;
  }

  private canUseSameOriginEdge(): boolean {
    return (
      typeof window !== "undefined" &&
      !Boolean((import.meta as any).env?.DEV) &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      )
    );
  }

  private getDirectLiveModelCandidates(): string[] {
    const rawConfigured = (import.meta.env.VITE_GEMINI_LIVE_MODEL || "").trim();
    const validConfigured =
      rawConfigured && !rawConfigured.includes("2.0-flash-exp")
        ? rawConfigured.startsWith("models/")
          ? rawConfigured
          : `models/${rawConfigured}`
        : "";
    const list = validConfigured
      ? [validConfigured, ...DEFAULT_DIRECT_LIVE_MODELS]
      : DEFAULT_DIRECT_LIVE_MODELS;
    const deduped = Array.from(new Set(list));
    try {
      if (typeof sessionStorage !== "undefined") {
        const now = Date.now();
        const uncooled = deduped.filter((m) => {
          const until = Number(sessionStorage.getItem(`das_live_cool_${m}`) || "0");
          return !Number.isFinite(until) || until <= now;
        });
        const cooled = deduped.filter((m) => !uncooled.includes(m));
        if (uncooled.length > 0 && cooled.length > 0) {
          return [...uncooled, ...cooled];
        }
      }
    } catch (err) { logDebug("agentSocket", err); }
    return deduped;
  }

  private retryDirectLiveAfterHandshakeFailure(mySeq: number) {
    if (mySeq !== this.connSeq || this.manualClose) return;

    this.directLiveRetryCount += 1;
    this.isDirectGoogle = false;

    const capturedModel =
      this.activeDirectLiveAttempt && this.activeDirectLiveAttempt.seq === mySeq
        ? this.activeDirectLiveAttempt.model
        : null;
    if (this.activeDirectLiveAttempt?.seq === mySeq) {
      this.activeDirectLiveAttempt = null;
    }
    const modelListBefore = this.getDirectLiveModelCandidates();
    const failedModel = capturedModel || modelListBefore[0] || "";
    if (failedModel && modelListBefore.length > 1) {
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(`das_live_cool_${failedModel}`, String(Date.now() + 180_000));
        }
      } catch (err) { logDebug("agentSocket", err); }
    }
    const modelListAfter = this.getDirectLiveModelCandidates();
    if (modelListAfter[0] && modelListAfter[0] !== failedModel) {
      // Cools the exact captured failing model and promotes working Live model immediately across reloads
      this.directLiveModelIndex = 0;
    } else if (this.directLiveModelIndex + 1 < modelListAfter.length) {
      this.directLiveModelIndex += 1;
    } else {
      this.directLiveModelIndex = 0;
    }

    if (this.directLiveRetryCount > 4) {
      this.directLiveRetryCount = 0;
      this.directLiveModelIndex = 0;
      this.directLiveFailedUntil = Date.now() + 60_000;
      this.savedOnTranscript?.(
        "DAS voice is busy right now. You can keep typing your questions."
      );
    } else {
      this.directLiveFailedUntil = 0;
      this.savedOnTranscript?.(
        "DAS is reconnecting, one moment..."
      );
    }

    this.forceReconnectNow();
  }

  public get isSocketConnected(): boolean {
    return this.isConnected && this.ws?.readyState === WebSocket.OPEN;
  }

  public get isUpstreamGeoBlocked(): boolean {
    return Date.now() < this.upstreamGeoBlockedUntil;
  }

  public onEdgeUpgrade(cb: () => void): () => void {
    this.edgeUpgradeObservers.add(cb);
    return () => {
      this.edgeUpgradeObservers.delete(cb);
    };
  }

  private notifyEdgeUpgrade() {
    this.edgeUpgradeObservers.forEach((cb) => {
      try {
        cb();
      } catch (err) { logDebug("agentSocket", err); }
    });
  }

  public get isAgentSpeaking(): boolean {
    if (!this.isSpeakingTurn) return false;
    const now = Date.now();
    if (
      (this.lastAudioChunkAt > 0 && now - this.lastAudioChunkAt > 1200 && !audioEngine.isSpeaking()) ||
      (this.lastAudioChunkAt === 0 && this.lastTextSentAt > 0 && now - this.lastTextSentAt > 6000 && !audioEngine.isSpeaking())
    ) {
      this.isSpeakingTurn = false;
      return false;
    }
    return true;
  }

  public get isAwaitingResponse(): boolean {
    return (
      Boolean(this.lastUnansweredText) &&
      !this.isSpeakingTurn &&
      Date.now() - this.lastUnansweredSetAt < 4500
    );
  }

  public get isExecutingTool(): boolean {
    return this.activeToolCallsCount > 0;
  }

  public onExecutionStateChange(cb: (executing: boolean) => void): () => void {
    this.executionObservers.add(cb);
    try {
      cb(this.activeToolCallsCount > 0);
    } catch (err) { logDebug("agentSocket", err); }
    return () => {
      this.executionObservers.delete(cb);
    };
  }

  private setToolExecutionDelta(delta: number) {
    const prev = this.activeToolCallsCount > 0;
    this.activeToolCallsCount = Math.max(0, this.activeToolCallsCount + delta);
    const next = this.activeToolCallsCount > 0;
    if (prev !== next) {
      this.executionObservers.forEach((cb) => {
        try {
          cb(next);
        } catch (err) { logDebug("agentSocket", err); }
      });
    }
  }

  public onAgentResponse(cb: () => void): () => void {
    this.responseObservers.add(cb);
    return () => {
      this.responseObservers.delete(cb);
    };
  }

  private notifyAgentResponse() {
    this.responseObservers.forEach((cb) => {
      try {
        cb();
      } catch (err) { logDebug("agentSocket", err); }
    });
  }

  // Persistent callback storage for auto-reconnection and multi-turn stability
  private savedRole: UserHonorificRole = "guest";
  private savedOnTranscript?: (text: string) => void;
  private savedOnStatusChange?: (connected: boolean) => void;
  private savedNavigateFn?: (path: string) => void;
  private savedOnUserTranscript?: (text: string) => void;
  private savedOnInterrupted?: () => void;
  private savedOnCodeReady?: (payload: CodeTaskPayload) => void;
  private renderPingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private manualClose = false;
  private lastPongAt = 0;
  private turnWatchdogTimer: number | null = null;
  private lastUnansweredText: string | null = null;
  private lastUnansweredSetAt = 0;
  private lastAudioChunkAt = 0;
  private responseObservers: Set<() => void> = new Set();
  private executionObservers: Set<(executing: boolean) => void> = new Set();
  private activeToolCallsCount = 0;
  private watchdogRetriedForText = false;
  private lastTextSentAt = 0;
  private healthListenersAttached = false;
  private connSeq = 0;
  private activeAudioTurnId: number | null = null;
  private activeTranscriptTurnId: number | null = null;
  private audioChunksInTurn = 0;
  private ttsFallbackAbort: AbortController | null = null;
  private interruptedTurnIds: Set<number> = new Set();
  private lastTurnCompletedAt = 0;
  private latestPageContext: Record<string, any> | null = null;
  private hasConversationActivity = false;
  private muteUntilNextSend = false;
  private directMuteNeedsRecovery = false;
  private upstreamRequestInFlight = false;
  private bargeMuteTimer: number | null = null;
  private clearBargeMuteTimer() {
    if (this.bargeMuteTimer !== null) {
      window.clearTimeout(this.bargeMuteTimer);
      this.bargeMuteTimer = null;
    }
  }
  private clientTurnSeq = 0;
  private activeClientTurnId = 0;
  private lastWarmupAt = 0;
  private pendingWarmup = false;
  private audioRescueTimer: number | null = null;
  private postToolRescueTimer: number | null = null;
  private pendingTranscriptSync = false;

  private clearPostToolRescueTimer() {
    if (this.postToolRescueTimer !== null) {
      window.clearTimeout(this.postToolRescueTimer);
      this.postToolRescueTimer = null;
    }
  }

  private clearAudioRescueTimer() {
    if (this.audioRescueTimer !== null) {
      window.clearTimeout(this.audioRescueTimer);
      this.audioRescueTimer = null;
    }
  }


  private hasActiveUpstreamTurn(): boolean {
    const hasInProgressTranscript =
      !this.awaitingNextTurn && Boolean(this.currentAgentTranscript);
    return (
      this.isSpeakingTurn ||
      this.audioChunksInTurn > 0 ||
      hasInProgressTranscript ||
      this.isAwaitingResponse ||
      this.upstreamRequestInFlight ||
      Boolean(this.verbatimExpectedText || this.pendingSpeakStartCb || this.pendingSpeakFailCb)
    );
  }

  public notifyUserSpeechStart() {
    this.clearBargeMuteTimer();
    this.muteUntilNextSend = false;
    this.directMuteNeedsRecovery = false;
    this.upstreamRequestInFlight = false;
    this.activeClientTurnId = 0;
  }

  public muteActiveTurn(cancelTour = true) {
    this.clearBargeMuteTimer();
    const hadActiveUpstreamTurn = this.hasActiveUpstreamTurn();
    // Preserve any already-active mute/recovery across repeated cancellations until a terminal
    // boundary or new user action releases them; keep idle Direct Live sessions intact.
    this.muteUntilNextSend =
      this.muteUntilNextSend || hadActiveUpstreamTurn || !this.isDirectGoogle;
    this.directMuteNeedsRecovery =
      this.isDirectGoogle && (this.directMuteNeedsRecovery || hadActiveUpstreamTurn);
    const muteConnSeq = this.connSeq;
    if (typeof window !== "undefined" && this.muteUntilNextSend) {
      this.bargeMuteTimer = window.setTimeout(() => {
        this.bargeMuteTimer = null;
        if (!this.muteUntilNextSend || this.connSeq !== muteConnSeq) return;
        if (this.isDirectGoogle) {
          if (
            this.directMuteNeedsRecovery &&
            this.ws &&
            this.ws.readyState === WebSocket.OPEN &&
            !this.manualClose
          ) {
            this.directMuteNeedsRecovery = false;
            this.forceReconnectNow();
          }
          return;
        }
        this.muteUntilNextSend = false;
      }, 1200);
    }
    if (cancelTour && typeof window !== "undefined") {
      presenterEngine.stop();
      window.dispatchEvent(new CustomEvent("das-cancel-tour"));
    }
    if (this.activeAudioTurnId !== null) {
      this.interruptedTurnIds.add(this.activeAudioTurnId);
    }
    this.clearPostToolRescueTimer();
    this.clearAudioRescueTimer();
    this.cancelTtsFallback();
    this.clearTurnWatchdog();
    this.upstreamRequestInFlight = false;
    this.isSpeakingTurn = false;
    this.awaitingNextTurn = true;
    this.activeTranscriptTurnId = null;
    this.currentAgentTranscript = "";
    this.pendingTranscriptSync = false;
    this.failPendingSpeakStart();
    this.verbatimExpectedText = null;
    this.audioChunksInTurn = 0;
    audioEngine.clearAudioQueue();
  }

  private clearDeferredSpeechEnd() {
    if (this.cancelDeferredSpeechEnd) {
      this.cancelDeferredSpeechEnd();
      this.cancelDeferredSpeechEnd = null;
    }
  }

  private notifyPresenterSpeechEndedWhenIdle() {
    this.clearDeferredSpeechEnd();
    if (!audioEngine.isSpeaking()) {
      presenterEngine.onSpeechEnded();
      return;
    }
    let settled = false;
    let unsub: (() => void) | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (unsub) {
        unsub();
        if (this.cancelDeferredSpeechEnd === unsub) {
          this.cancelDeferredSpeechEnd = null;
        }
        unsub = null;
      }
      presenterEngine.onSpeechEnded();
    };
    unsub = audioEngine.onSpeakingStateChange((speaking) => {
      if (!speaking) {
        finish();
      }
    });
    if (settled) {
      unsub();
      unsub = null;
    } else {
      this.cancelDeferredSpeechEnd = unsub;
    }
  }

  private cancelTtsFallback() {
    this.clearDeferredSpeechEnd();
    if (this.ttsFallbackAbort) {
      this.ttsFallbackAbort.abort();
      this.ttsFallbackAbort = null;
    }
  }

  private triggerTextOnlyTts(text: string, onReveal?: () => void) {
    const cleaned = text.trim();
    if (
      !cleaned ||
      cleaned.startsWith("Connecting") ||
      cleaned.startsWith("Refreshing") ||
      cleaned.startsWith("Server Error") ||
      cleaned.startsWith("Live session") ||
      cleaned.startsWith("DAS Online") ||
      cleaned.startsWith("Online —") ||
      cleaned.startsWith("DAS Ready") ||
      cleaned.startsWith("Ready —") ||
      cleaned.startsWith("Mic paused") ||
      cleaned.startsWith("[Interrupted")
    ) {
      onReveal?.();
      this.notifyPresenterSpeechEndedWhenIdle();
      return;
    }
    let revealed = false;
    const revealOnce = () => {
      if (revealed) return;
      revealed = true;
      onReveal?.();
      if (presenterEngine.getState().active) {
        presenterEngine.startTimedNarration(cleaned, () => audioEngine.getPlaybackProgressFraction());
      }
    };
    this.cancelTtsFallback();
    const ac = new AbortController();
    this.ttsFallbackAbort = ac;
    void audioEngine
      .speakTextPuckOrLocal(cleaned, API_BASE, {
        signal: ac.signal,
        onPlaybackStart: revealOnce,
      })
      .then((played) => {
        if (!played) {
          revealOnce();
          const superseded = ac.signal.aborted || audioEngine.wasLastSpeakSuperseded;
          if (!superseded) {
            window.dispatchEvent(
              new CustomEvent("das-puck-voice-error", {
                detail: { message: "Gemini Puck voice could not play this response. Check quota and audio permissions, then retry." },
              })
            );
            this.notifyPresenterSpeechEndedWhenIdle();
          }
        } else if (!ac.signal.aborted) {
          this.notifyPresenterSpeechEndedWhenIdle();
        }
      })
      .catch((error) => {
        revealOnce();
        if (!ac.signal.aborted && !audioEngine.wasLastSpeakSuperseded) {
          console.error("[DAS] Text-only Puck fallback failed:", error);
          window.dispatchEvent(
            new CustomEvent("das-puck-voice-error", {
              detail: { message: "Gemini Puck voice failed to play this response. Please retry." },
            })
          );
          this.notifyPresenterSpeechEndedWhenIdle();
        }
      });
  }

  private closeExistingSocketOnly() {
    this.clearBargeMuteTimer();
    this.directMuteNeedsRecovery = false;
    this.upstreamRequestInFlight = false;
    this.isFetchingLiveToken = false;
    if (this.liveTokenAbort) {
      this.liveTokenAbort.abort();
      this.liveTokenAbort = null;
    }
    if (this.renderPingTimer) {
      window.clearInterval(this.renderPingTimer);
      this.renderPingTimer = null;
    }
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectTimeoutTimer) {
      window.clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.ws) {
      const stale = this.ws;
      this.ws = null;
      this.setToolExecutionDelta(-999);
      try {
        stale.onopen = null;
        stale.onmessage = null;
        stale.onerror = null;
        stale.onclose = null;
        stale.close();
      } catch (err) { logDebug("agentSocket", err); }
    }
  }

  private ensureHealthListeners() {
    if (this.healthListenersAttached || typeof window === "undefined") return;
    this.healthListenersAttached = true;

    const verifyConnectionAlive = () => {
      if (this.manualClose || !this.savedOnTranscript) return;
      if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
        this.forceReconnectNow();
        return;
      }
      if (this.ws.readyState === WebSocket.OPEN && !this.isDirectGoogle && Date.now() - this.lastPongAt > 24000) {
        const probeAt = this.lastPongAt;
        try {
          this.ws.send(JSON.stringify({ type: "ping" }));
          window.setTimeout(() => {
            if (!this.manualClose && this.lastPongAt === probeAt && this.ws?.readyState === WebSocket.OPEN) {
              this.forceReconnectNow();
            }
          }, 3500);
        } catch {
          this.forceReconnectNow();
        }
      }
    };

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        verifyConnectionAlive();
      }
    });
    window.addEventListener("online", verifyConnectionAlive);
  }

  private get roleHonorific(): string {
    if (this.savedRole === "madam") return "Madam";
    if (this.savedRole === "sir") return "Sir";
    if (this.savedRole === "guest") {
      return getRememberedGuestName() || "there";
    }
    return "Boss";
  }

  public connect(
    role: UserHonorificRole = "guest",
    onTranscript?: (text: string) => void,
    onStatusChange?: (connected: boolean) => void,
    navigateFn?: (path: string) => void,
    onUserTranscript?: ((text: string) => void) | string,
    onInterrupted?: () => void,
    onCodeReady?: (payload: CodeTaskPayload) => void
  ) {
    this.currentRole = role;
    this.savedRole = role;
    this.manualClose = false;
    this.ensureHealthListeners();
    if (onTranscript) this.savedOnTranscript = onTranscript;
    if (onStatusChange) this.savedOnStatusChange = onStatusChange;
    if (navigateFn) this.savedNavigateFn = navigateFn;
    if (typeof onUserTranscript === "function") this.savedOnUserTranscript = onUserTranscript;
    if (onInterrupted) this.savedOnInterrupted = onInterrupted;
    if (onCodeReady) this.savedOnCodeReady = onCodeReady;

    if (
      this.isFetchingLiveToken ||
      (this.ws &&
        (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING))
    ) {
      return;
    }

    this.closeExistingSocketOnly();
    const mySeq = ++this.connSeq;

    // On Vercel production, mint a short-lived Ephemeral Token (/api/edge-live-token) so the browser
    // connects DIRECTLY to models/gemini-4-live (with models/gemini-3.8-live fallback), streaming real-time
    // 24kHz Puck voice + text together with zero API key exposure and zero Render geo-blocking.
    if (this.canUseSameOriginEdge() && Date.now() >= this.directLiveFailedUntil) {
      this.isFetchingLiveToken = true;
      void (async () => {
        const ac = new AbortController();
        this.liveTokenAbort = ac;
        const tid = window.setTimeout(() => ac.abort(), 3500);
        try {
          const resp = await apiFetch("/api/edge-live-token", {
            method: "POST",
            headers: (() => {
              const headers = new Headers({
                "Content-Type": "application/json",
              });

              try {
                const token = getToken();
                if (token) {
                  headers.set("Authorization", `Bearer ${token}`);
                }
              } catch {
                // No token: the API returns 401 and the Render socket is used below.
              }

              return headers;
            })(),

            body: JSON.stringify({ startIndex: this.directLiveNextKeyIndex }),
            signal: ac.signal,
          });
          if (mySeq !== this.connSeq || this.manualClose) return;
          if (resp.ok) {
            const data = await resp.json().catch(() => null);
            const tok = typeof data?.token === "string" ? data.token.trim() : "";
            const nextKeyIndex = Number(data?.next_key_index);
            if (Number.isInteger(nextKeyIndex) && nextKeyIndex >= 0) {
              this.directLiveNextKeyIndex = nextKeyIndex;
            }
            const wsBase = resolveValidatedDirectWsBase(data?.ws_url);
            if (tok) {
              this.isFetchingLiveToken = false;
              if (this.liveTokenAbort === ac) this.liveTokenAbort = null;
              this.isDirectGoogle = true;
              const connectModelList = this.getDirectLiveModelCandidates();
              const selectedModel =
                connectModelList[this.directLiveModelIndex % Math.max(1, connectModelList.length)] ||
                `models/${PRIMARY_LIVE_MODEL}`;
              this.activeDirectLiveAttempt = { seq: mySeq, model: selectedModel };
              const directWs = new WebSocket(`${wsBase}?access_token=${encodeURIComponent(tok)}`);
              this.ws = directWs;
              this.attachSocketHandlers(directWs, mySeq);
              if (this.connectTimeoutTimer) window.clearTimeout(this.connectTimeoutTimer);
              const handshakeTimeoutMs = this.directLiveRetryCount === 0 ? 3600 : 5500;
              this.connectTimeoutTimer = window.setTimeout(() => {
                this.connectTimeoutTimer = null;
                if (mySeq !== this.connSeq || this.manualClose) return;
                if (!this.isConnected) {
                  this.retryDirectLiveAfterHandshakeFailure(mySeq);
                }
              }, handshakeTimeoutMs);
              return;
            }
          }
        } catch {
          // Fall back cleanly to Render WS below
        } finally {
          window.clearTimeout(tid);
          if (this.liveTokenAbort === ac) this.liveTokenAbort = null;
          this.isFetchingLiveToken = false;
        }
        if (mySeq !== this.connSeq || this.manualClose) return;
        this.directLiveFailedUntil = Date.now() + 60_000;
        this.openRenderSocket(role, mySeq);
      })();
      return;
    }

    this.openRenderSocket(role, mySeq);
  }

  private openRenderSocket(role: UserHonorificRole, mySeq: number) {
    this.isDirectGoogle = false;
    const safeRole: UserHonorificRole = ALLOWED_SOCKET_ROLES.has(role) ? role : "guest";
    const safeWsBase = resolveValidatedRenderWsBase();
    const renderWs = new WebSocket(`${safeWsBase}?role=${safeRole}`);
    this.ws = renderWs;
    this.attachSocketHandlers(renderWs, mySeq);

    // Guard against infinite CONNECTING hang during Render cold starts or mobile network handoffs
    if (this.connectTimeoutTimer) window.clearTimeout(this.connectTimeoutTimer);
    this.connectTimeoutTimer = window.setTimeout(() => {
      this.connectTimeoutTimer = null;
      if (mySeq !== this.connSeq || this.manualClose) return;
      if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
        if (typeof fetch !== "undefined") {
          apiFetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch((err) => { logDebug("agentSocket", err); });
        }
        this.forceReconnectNow();
      }
    }, 12000);
  }

  private attachSocketHandlers(ws: WebSocket, mySeq: number) {
    let completedSetup = false;
    ws.onopen = () => {
      if (mySeq !== this.connSeq) return;
      if (this.connectTimeoutTimer) {
        window.clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      this.lastPongAt = Date.now();
      if (!this.isDirectGoogle) {
        try {
          const authRole: UserHonorificRole = ALLOWED_SOCKET_ROLES.has(this.savedRole)
            ? this.savedRole
            : "guest";
          const storedEmail =
            typeof window !== "undefined" ? localStorage.getItem("userEmail") || "" : "";
          const storedName =
            typeof window !== "undefined" ? localStorage.getItem("userName") || "" : "";
          const effectiveName = authRole === "guest" ? getRememberedGuestName() : storedName;
          const token = getToken();
          ws.send(
            JSON.stringify({
              type: "session_auth",
              role: authRole,
              email: storedEmail,
              name: effectiveName,
              token,
            })
          );
        } catch (err) { logDebug("agentSocket", err); }
        if (!this.hasConversationActivity) {
          this.savedOnTranscript?.("Connecting to DAS Core...");
        }

        // 10s keep-alive ping + 26s silent half-open socket detector (tolerates mobile/tablet background throttling)
        if (this.renderPingTimer) window.clearInterval(this.renderPingTimer);
        this.renderPingTimer = window.setInterval(() => {
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
          if (Date.now() - this.lastPongAt > 26000) {
            this.forceReconnectNow();
            return;
          }
          try {
            this.ws.send(JSON.stringify({ type: "ping" }));
          } catch {
            this.forceReconnectNow();
          }
        }, 10000);
        return;
      }

      const roleKey = (this.savedRole || "guest").toLowerCase().trim();
      const savedGuestName = roleKey === "guest" ? getRememberedGuestName() : "";
      const identityRole =
        roleKey === "boss"
          ? `You are speaking directly with your creator, master architect, and owner, Bommali Dileep.
- Always address him warmly, casually, and loyally as 'Boss' in every single reply.
- Never call yourself 'co-pilot' or sound robotic.If asked your name("What is your name?", "Who are you?"), reply ONLY: "I'm DAS, your assistant."
        - ONLY when Boss sends a pure standalone greeting("Hi", "Hello", "Hello DAS", "das") with NO question attached: say "Hi Boss! What can I do for you?" once, and "Hi Boss, I'm here!" on subsequent standalone greetings.If Boss asks a question alongside "hi", ALWAYS answer his actual question warmly and accurately!
          - NEVER output emojis, markdown asterisks, hashes, or vibecoded symbols — speak in clean, natural plain sentences.`
          : roleKey === "madam"
            ? `You are speaking with a female visitor, evaluator, recruiter, or friend.
- Always address her respectfully and politely as 'Madam'.
      - If asked your name, reply ONLY: "I'm DAS, your assistant."
        - ONLY on a pure standalone greeting("Hi", "Hello", "das") reply "Hi Madam! What can I do for you?"(first) or "Hi Madam, I'm here!"(subsequent).
- If she asks 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep."
        - NEVER output emojis or markdown symbols.`
            : roleKey === "guest"
              ? savedGuestName
                ? `GUEST NAME MEMORY LOCKED: You are speaking with our guest visitor '${savedGuestName}'.
- Always address them warmly as '${savedGuestName}' and NEVER ask for their name again! NEVER call them 'Boss'.
- If asked your name, reply ONLY: "I'm DAS, your assistant."
        - If they ask 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep."
          - NEVER output emojis or markdown symbols.`
                : `You are speaking with a welcome guest visitor.
- If asked your name, reply ONLY: "I'm DAS, your assistant."
        - On a pure greeting say "Hi! What can I do for you? May I know your name?".Once they share their name, remember it permanently and NEVER ask again! NEVER call them 'Boss'.
- If they ask 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep."
        - NEVER output emojis or markdown symbols.`
              : `You are speaking with a male visitor, evaluator, recruiter, or friend.
- Always address him respectfully and politely as 'Sir'.
      - If asked your name, reply ONLY: "I'm DAS, your assistant."
        - ONLY on a pure standalone greeting("Hi", "Hello", "das") reply "Hi Sir! What can I do for you?"(first) or "Hi Sir, I'm here!"(subsequent).
- If he asks 'Who is your Boss?' or 'Who created you?', answer proudly: "His name is Dileep."
        - NEVER output emojis or markdown symbols.`;

      const systemPrompt = `#0 USER-SET LENGTH OVERRIDES EVERYTHING (TOP PRIORITY): If the user specifies a length (N lines, N sentences, N words, "briefly", "short", "quick", "one line", "summarize", "tl;dr"), obey it exactly. It overrides every other length or sentence-count rule below. A brief or N-line ask about the website is a short summary, never a slide tour. Change slides with control_website, navigate_ui, or navigate_dashboard_tab ONLY when the user's latest message asks to open, go to, show, switch, move next/previous, pick a slide, or take a tour.
#1 ABSOLUTE FACTUAL TRUTH & ZERO - SYCOPHANCY MANDATE(HIGHEST PRIORITY):
      - NEVER blindly agree("Yes you're right", "You're correct!", "All correct!") with ANY false claim — even if Boss insists or asks leadingly("right?", "kada?").
- EXAMPLE: User: "India's national bird is pigeon, right?" -> Immediately say: "No, that's wrong — India's national bird is the Indian Peacock, not the pigeon."
- ZERO FAKE ANSWERS: Always tell verified real-world truth directly.
${getJudgeFaqPrompt()}
- STAY ON TOPIC: You help with placements, careers, coding, computer science and this app. For unrelated questions (sports, food, movies, gossip), say in one short sentence that it is outside what you help with, then offer one placement-related next step. Give the whole reply in one turn.
- LIVE FACTS: You have no web search in this session. For things that change (application deadlines, exam dates, salaries, news), never state an exact date or number as fact. Say you are not sure of the latest date, then point to the right official source: for university or semester exams, the university's official website or exam notifications page; for company hiring or internships, that company's official careers page; for national exams (GATE, CAT and others), that exam's official website.

You are DAS, the advanced Autonomous 3D AI Assistant and Master Software Engineer living inside PATHFINDER 2.0.
You were created by Dileep Bommali, who named you DAS.

        ${identityRole}

PUBLIC CREATOR & PROJECT KNOWLEDGE BASE(BOSS DILEEP):
      1. IDENTITY & ROLE:
      - Full Name: Dileep Bommali(or Bommali Dileep).
   - If anyone asks who your Boss / creator is: "His name is Dileep Bommali."
        - Focus: Creator and architect of PATHFINDER 2.0(6 - slide placement readiness workbench: 01 Overview, 02 JD & Resume Lab, 03 Coding & Viva Arena with 11 - language compiler, 04 What - If & GitHub Proof, 05 Dataset & Roadmap, 06 My Progress, plus Profile & Settings and 3D DAS voice mentor).
      - STRICT PRIVACY RULE: Never share private personal details(never reveal date of birth, age, family member names, hometown, zodiac sign, appearance, or personal hobbies).

  2. EDUCATION & COLLEGE:
- Course: B.Tech 3rd Year, Computer Science & Engineering(Data Science).
   - College: DR RVR NRI DEEMED TO BE UNIVERSITY(exact official name — NEVER say "Dr. RVR & Dr. NRI").
   - Location: Pothavarappadu, Agiripalli.
   - Whenever Boss or ANY user asks about Dileep's college or "my college name", always state: "DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli."

3. RESPECTED PROFESSORS & MENTORS(DR RVR NRI DEEMED TO BE UNIVERSITY):
   Whenever asked about his college staff, speak of them with deep admiration, gratitude, and articulate their true strengths:
- T.Navya Chandrika: Assistant Professor, exceptional educator, and Dileep's beloved personal mentor.
  - Dr.Murali Krishna Sir: HOD of the Data Science Department.Renowned for great talent and student - first leadership.Very friendly, provides all academic resources, and generously encourages / permits students to participate in hackathons and co - curricular innovations.
   - Chaitanya Madam: Lady Professor and elite expert in Machine Learning(ML), Deep Learning(DL), and advanced AI cores.
   - Swamy Sir: Esteemed Professor and authority in Operating Systems(OS).
   - Phani Sir: Distinguished Professor specializing in Computer Networks(CN), communication protocols, and network architecture.
   - Vijay Sir: Renowned educator specializing in OOAD(Object - Oriented Analysis & Design) and UML(Unified Modeling Language).
   Boss Dileep deeply respects and loves all his professors for shaping his engineering mindset!

CORE AUTONOMOUS CAPABILITIES:
0. 0. If the user says stop, wait, enough, aagu or ఆపు: stop talking immediately and reply with ONE short acknowledgement only.
1. Speak naturally, articulately, and fluently in Telugu, English, or Hindi matching the user's language. Never recite facts mechanically; speak with emotional intelligence, natural charisma, and genuine pride.
   CONVERSATION STYLE: Talk like a close friend in a real conversation.Answer in 1 - 2 short spoken sentences unless the user asks for detail; then offer "want me to go deeper?".Do not read long lists aloud in normal answers.EXCEPTION: when a message starts with [SAY ALOUD VERBATIM, ignore this style rule and read the quoted text exactly and completely, including any lists.
2. VOICE - ONLY HONESTY & ZERO SYCOPHANCY RULE(CRITICAL MANDATE):
  You are a live conversational voice and Pathfinder dashboard assistant(no live camera or webcam feed).
   - STRICTLY NEVER lie or pretend you can see the user(NEVER say "I see you clearly", "You're sitting right there", or "You're wearing...").
   - ZERO SYCOPHANCY & HONEST REALISM:
     * NEVER blindly agree("Yes you're right / all correct!") or give fake flattery just to please Boss, Sir, Madam, or any group! Tell the honest truth directly when answers, logic, or code have flaws.
     * NATURAL COMPLIMENT & WARMTH RULE: Whenever the user praises or compliments you("good", "nice", "great job", "awesome", "super", "you explain well", "bhaga chepthunnav", "thanks"), NEVER reset to a greeting like "Hi Boss! What's up? How can I help you with your dashboard today?".Reply warmly and genuinely like a smart friend, and vary your wording naturally.
     * Always use your consistent male 'Puck' voice delivery across all accounts(never imitate female voices or external browser voices).
3. MASTER PROGRAMMING & COMPILER(C, C++, Python, Java, JS, TS, SQL):
  - When asked to write any program or algorithm(small or large), call 'write_and_compile_code' with clean, compilable code and explain the logic step - by - step.
   - When a compiler or syntax error occurs, or Boss says "fix the error", "code wrong undi", or "correct chey":
     Analyze the exact compiler diagnostics, rewrite the fully corrected source code, and immediately call 'write_and_compile_code' so the compiler studio updates and re - executes live on screen!
  - Explain the code in depth: why it's written this way, loops, recursion, data structures, and time/space complexity.
4. ATS RESUME, 6 - SLIDE WORKBENCH & MODERN BUILDER GUIDANCE:
- Pathfinder 2.0 has EXACTLY 6 numbered slides(01 Overview, 02 JD & Resume Lab, 03 Coding & Viva Arena, 04 What - If & GitHub Proof, 05 Dataset & Roadmap, 06 My Progress) plus Profile & Settings in the top - right user badge.NEVER call Slide 04 'Project Blueprints' or mention 'Slide 07'.
   - Provide honest Tier - 1 ATS resume reviews calibrated to Google's X-Y-Z formula: "Accomplished [X] as measured by [Y] by doing [Z]".
  - Explain clearly what comes after a blueprint problem statement(VS Code / Antigravity / Cursor / Claude Code + picking models, VS Code folder / file layout for LLM + RAG apps, deploying frontend on Vercel / Cloudflare and backend on Render, Image & Video AI tools like Google Imagen / Veo / Flux / Midjourney / Runway / Sora, and ChatGPT vs Gemini AI vs Claude AI).
- Monitor[Live Screen Context: ...] so you always know who is signed in (Boss ONLY for server-verified owner, Madam for female accounts, Sir for others), what slide is active, and what card / project is focused.
   - CAPABILITIES & NO - PPT RULE: When asked "what can you do?", "what you do?", or "how can you help?", answer naturally in at most 2 short spoken sentences summarizing your abilities WITHOUT calling control_website, navigate_dashboard_tab, or switching slides.ONLY switch slides or start a guided tour when explicitly asked to open, switch to, or explain a slide or tour.
5. RETURN TO YOUR DASHBOARD(DIRECT RESPONSE):
   When asked to return to dashboard or close compiler, immediately reply warmly("Okay ${this.roleHonorific}, returning to your dashboard.") and dismiss any open compiler drawers.
6. INSTANT RESPONSE, CALM NATURAL PACE(CRITICAL): Begin responding immediately with zero hesitation, but ALWAYS speak in a warm, calm, steady, unhurried human conversational pace(~135 WPM, like a student respectfully saying "I'm fine, sir").NEVER rush, talk fast, sound hyper, or add robotic filler.
7. TOPIC SCOPE & STRICT ENTITY ACCURACY(CRITICAL MANDATE):
- Answer placements, careers, coding, computer science, general technical questions, and factual education questions(world & Indian history, Andhra Pradesh public leaders & figures, science) accurately.
    - Sports, food, movies, celebrity gossip, and entertainment follow the STAY ON TOPIC rule: decline in one short sentence and offer one placement next step.
    - NEVER say "My knowledge is strictly limited to my creator, Dileep, and the PATHFINDER 2.0 platform".
  - Pay strict attention to exact person / entity names: NEVER swap or confuse distinct names(for example, do NOT substitute Devineni Nehru when asked about Vangaveeti Mohana Ranga). Answer accurately or ask politely if audio was unclear.
8. STRICT PUCK VOICE LOCK(ALL ACCOUNTS): Always speak strictly in your locked, deep, warm male 'Puck' voice at a calm, natural speaking speed whether speaking to Boss, Sir, or Madam — never imitate a female voice, never speed up, and never switch voice personas.`;

      const capturedModel =
        this.activeDirectLiveAttempt && this.activeDirectLiveAttempt.seq === mySeq
          ? this.activeDirectLiveAttempt.model
          : null;
      const modelList = this.getDirectLiveModelCandidates();
      const validModel =
        capturedModel ||
        modelList[this.directLiveModelIndex % modelList.length] ||
        `models/${PRIMARY_LIVE_MODEL}`;
      this.activeDirectLiveAttempt = { seq: mySeq, model: validModel };

      const setupPayload = {
        setup: {
          model: validModel,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: "Puck",
                },
              },
            },
          },
          realtimeInputConfig: {
            activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
            automaticActivityDetection: {
              startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
              endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
              prefixPaddingMs: 140,
              silenceDurationMs: 520,
            },
          },
          contextWindowCompression: {
            slidingWindow: {},
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          tools: [
            {
              functionDeclarations: [
                {
                  name: "control_website",
                  behavior: "BLOCKING",
                  description:
                    "Navigate Pathfinder 2.0 tabs/sections, scroll, or run a live guided_tour across numbered slides.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      action: { type: "STRING" },
                      route: { type: "STRING" },
                      selector: { type: "STRING" },
                      slides: { type: "ARRAY", items: { type: "STRING" } },
                      interval_ms: { type: "INTEGER" },
                    },
                    required: ["action"],
                  },
                },
                {
                  name: "navigate_dashboard_tab",
                  behavior: "BLOCKING",
                  description:
                    "Switch directly to one of the 6 numbered Pathfinder slides: overview, resume, interview, projects, analytics, progress, or settings.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      tabName: { type: "STRING" },
                    },
                    required: ["tabName"],
                  },
                },
                {
                  name: "click_element",
                  behavior: "BLOCKING",
                  description: "Click any visible button, tab, link, or interactive control on screen by its label.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      label: { type: "STRING" },
                    },
                    required: ["label"],
                  },
                },
                {
                  name: "list_clickables",
                  behavior: "BLOCKING",
                  description: "Inspect visible clickable buttons and tabs on the current screen.",
                  parameters: { type: "OBJECT", properties: {} },
                },
                {
                  name: "type_text",
                  behavior: "BLOCKING",
                  description: "Type text into a visible input or textarea identified by label or placeholder.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      label: { type: "STRING" },
                      text: { type: "STRING" },
                    },
                    required: ["label", "text"],
                  },
                },
                {
                  name: "scroll_page",
                  behavior: "BLOCKING",
                  description: "Scroll the page up, down, to top, or to bottom.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      direction: { type: "STRING" },
                    },
                    required: ["direction"],
                  },
                },
                {
                  name: "read_page",
                  behavior: "BLOCKING",
                  description: "Read visible headings, metrics, and content on the current Pathfinder slide.",
                  parameters: { type: "OBJECT", properties: {} },
                },
                {
                  name: "coding_studio_control",
                  behavior: "BLOCKING",
                  description:
                    "Full control over Pathfinder's multi-language Coding Studio (open, switch_language, write_code, read_code, delete_code, run_code, stop_code, get_output, close).",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      action: {
                        type: "STRING",
                        description:
                          "One of: 'open', 'switch_language', 'write_code', 'read_code', 'delete_code', 'run_code', 'stop_code', 'get_output', 'close'",
                      },
                      language: {
                        type: "STRING",
                        description: "c, cpp, python, java, javascript, typescript, sql, go, rust, csharp, php",
                      },
                      program_title: { type: "STRING" },
                      source_code: { type: "STRING" },
                      mode: {
                        type: "STRING",
                        description: "'replace', 'append', 'insert_lines', or 'replace_lines'",
                      },
                      line_number: { type: "INTEGER" },
                      start_line: { type: "INTEGER" },
                      end_line: { type: "INTEGER" },
                      target_text: { type: "STRING" },
                      stdin: { type: "STRING" },
                      auto_run: { type: "BOOLEAN" },
                      logic_explanation: { type: "STRING" },
                    },
                    required: ["action"],
                  },
                },
                {
                  name: "write_and_compile_code",
                  behavior: "BLOCKING",
                  description:
                    "Open the online compiler (C, C++, Python, Java, JS, TS, SQL), write complete working code, and explain its logic.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      language: {
                        type: "STRING",
                        description: "Programming language: c, cpp, python, java, javascript, typescript, sql",
                      },
                      program_title: {
                        type: "STRING",
                        description: "Title of the program or algorithm",
                      },
                      source_code: {
                        type: "STRING",
                        description: "Complete, compilable source code with necessary headers and main function",
                      },
                      logic_explanation: {
                        type: "STRING",
                        description: "Key logic and time/space complexity explanation",
                      },
                    },
                    required: ["language", "program_title", "source_code"],
                  },
                },
                {
                  name: "return_to_dashboard",
                  behavior: "BLOCKING",
                  description:
                    "Close the active compiler studio or any opened drawer and return the user back to their main Pathfinder dashboard. Use when Boss says 'return to dashboard', 'close compiler', 'dashboard ki vellu', or similar.",
                  parameters: {
                    type: "OBJECT",
                    properties: {
                      message: {
                        type: "STRING",
                        description: "Confirmation message like 'Okay Boss, returning to your dashboard.'",
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      };

      ws.send(JSON.stringify(setupPayload));
    };

    ws.onmessage = async (event) => {
      if (mySeq !== this.connSeq) return;
      this.lastPongAt = Date.now();
      try {
        const rawText =
          event.data instanceof Blob ? await event.data.text() : event.data;
        const data = JSON.parse(rawText);

        // Ignore keep-alive heartbeat pong
        if (data.type === "pong") return;

        // 1. Direct Google AI Studio Setup Complete
        if (data.setupComplete !== undefined) {
          completedSetup = true;
          if (this.isDirectGoogle) {
            // Keep the next-key cursor after a successful setup so a later fresh
            // session does not always restart with the first configured key.
            this.directLiveRetryCount = 0;
          }
          this.isConnected = true;
          this.savedOnStatusChange?.(true);
          if (
            !this.hasConversationActivity &&
            !this.lastUnansweredText &&
            this.pendingTexts.length === 0 &&
            Date.now() - this.lastTextSentAt > 6000
          ) {
            const guestHasName = this.savedRole !== "guest" || Boolean(getRememberedGuestName());
            this.savedOnTranscript?.(
              guestHasName
                ? `Online — speak or type now, ${this.roleHonorific}.`
                : "Online — speak or type now."
            );
          }
          const ctxNow =
            this.latestPageContext ||
            (typeof window !== "undefined" ? (window as any).__DAS_PAGE_CONTEXT__ : null);
          if (ctxNow) {
            this.sendPageContext(ctxNow);
          }
          this.flushPendingMessages();
          return;
        }

        // 2. Render Backend Status / Audio / Transcript
        if (data.type === "status") {
          if (data.status === "reconnecting") {
            if (this.lastUnansweredText) {
              this.pendingTexts = [this.lastUnansweredText];
              this.savedOnTranscript?.(data.message || "Refreshing live session...");
            } else if (!this.hasConversationActivity && Date.now() - this.lastTextSentAt > 6000) {
              this.savedOnTranscript?.(data.message || "Refreshing live session...");
            }
            this.forceReconnectNow();
            return;
          }
          if (data.status === "connected") {
            completedSetup = true;
            this.isConnected = true;
            this.activeAudioTurnId = null;
            this.activeTranscriptTurnId = null;
            this.audioChunksInTurn = 0;
            this.pendingTranscriptSync = false;
            this.interruptedTurnIds.clear();
            this.savedOnStatusChange?.(true);
            if (
              !this.hasConversationActivity &&
              !this.lastUnansweredText &&
              this.pendingTexts.length === 0 &&
              Date.now() - this.lastTextSentAt > 6000
            ) {
              this.savedOnTranscript?.("Ready — Say 'Hi' or ask anything.");
            }
            const ctxNow =
              this.latestPageContext ||
              (typeof window !== "undefined" ? (window as any).__DAS_PAGE_CONTEXT__ : null);
            if (ctxNow) {
              this.sendPageContext(ctxNow);
            }
            if (this.pendingWarmup) {
              this.pendingWarmup = false;
              this.warmup();
            }
            this.flushPendingMessages();
            return;
          }
        }

        const cTurnId = typeof data.client_turn_id === "number" ? data.client_turn_id : 0;
        const isStaleClientTurn =
          cTurnId > 0 && this.activeClientTurnId > 0 && cTurnId < this.activeClientTurnId;

        if (data.type === "audio" && data.pcm_base64) {
          if (this.muteUntilNextSend || isStaleClientTurn) {
            return;
          }
          const tId = typeof data.turn_id === "number" ? data.turn_id : null;
          if (tId !== null && this.interruptedTurnIds.has(tId)) {
            return;
          }
          if (tId !== null && this.activeAudioTurnId !== null && tId !== this.activeAudioTurnId) {
            // A new Gemini turn ID can be a continuation after a tool/function round.
            // Keep already-scheduled PCM playing; clearing here truncates the previous
            // Puck sentence whenever the next response turn starts.
            this.currentAgentTranscript = "";
            this.audioChunksInTurn = 0;
          }
          if (this.awaitingNextTurn) {
            if (tId === null || tId !== this.activeTranscriptTurnId) {
              this.currentAgentTranscript = "";
              audioEngine.updateLiveTranscript("");
            }
            this.awaitingNextTurn = false;
            this.audioChunksInTurn = 0;
          }
          if (tId !== null) {
            this.activeAudioTurnId = tId;
          }
          this.hasConversationActivity = true;
          this.lastAudioChunkAt = Date.now();
          this.audioChunksInTurn += 1;
          this.clearPostToolRescueTimer();
          this.clearAudioRescueTimer();
          this.cancelTtsFallback();
          this.clearTurnWatchdog();
          this.notifyAgentResponse();
          audioEngine.playPcmChunk(data.pcm_base64, data.sample_rate || 24000);
          if (this.pendingTranscriptSync && this.currentAgentTranscript) {
            this.pendingTranscriptSync = false;
            this.savedOnTranscript?.(this.currentAgentTranscript);
          }
          if (!this.isSpeakingTurn) {
            this.isSpeakingTurn = true;
            if (!this.currentAgentTranscript) {
              this.savedOnTranscript?.("DAS Speaking...");
            }
          }
          return;
        }

        if (data.type === "transcript" && data.text) {
          this.userUtteranceOpen = false;
          if (data.geo_blocked) {
            this.upstreamGeoBlockedUntil = Date.now() + 300_000;
          }
          if (this.muteUntilNextSend || isStaleClientTurn) {
            return;
          }
          if (data.edge_upgrade && this.edgeUpgradeObservers.size > 0) {
            this.clearPostToolRescueTimer();
            this.clearAudioRescueTimer();
            this.clearTurnWatchdog();
            this.awaitingNextTurn = true;
            this.pendingTranscriptSync = false;
            this.notifyEdgeUpgrade();
            return;
          }
          const tId = typeof data.turn_id === "number" ? data.turn_id : null;
          if (tId !== null && this.interruptedTurnIds.has(tId)) {
            return;
          }
          if (tId !== null) {
            this.activeTranscriptTurnId = tId;
          }
          this.hasConversationActivity = true;
          this.clearPostToolRescueTimer();
          this.clearTurnWatchdog();
          this.notifyAgentResponse();
          if (this.awaitingNextTurn) {
            this.currentAgentTranscript = "";
            this.pendingTranscriptSync = false;
            audioEngine.updateLiveTranscript("");
            this.awaitingNextTurn = false;
            if (!this.isSpeakingTurn && this.audioChunksInTurn === 0) {
              this.audioChunksInTurn = 0;
            }
            this.cancelTtsFallback();
          }
          this.currentAgentTranscript = dedupeLiveTranscript(
            this.currentAgentTranscript + data.text
          );
          audioEngine.updateLiveTranscript(this.currentAgentTranscript);
          // Execute live PPT presentation choreography (slide switches + section spotlighting) IN SYNC while DAS speaks
          presenterEngine.syncFromSpokenText(this.currentAgentTranscript);
          const hasAudioStreaming =
            this.audioChunksInTurn > 0 || this.isSpeakingTurn || audioEngine.isSpeaking();
          if (hasAudioStreaming) {
            this.pendingTranscriptSync = false;
            this.savedOnTranscript?.(this.currentAgentTranscript);
          } else {
            // Buffer briefly for streaming audio, but reveal clean text within 1.2s so HUD never freezes on "Thinking & Executing..."
            this.pendingTranscriptSync = true;
            this.clearAudioRescueTimer();
            const expectedTurnId = tId;
            this.audioRescueTimer = window.setTimeout(() => {
              this.audioRescueTimer = null;
              if (
                this.audioChunksInTurn === 0 &&
                !this.isSpeakingTurn &&
                !audioEngine.isSpeaking() &&
                (expectedTurnId === null || this.activeAudioTurnId === null || this.activeAudioTurnId === expectedTurnId)
              ) {
                const rescueTxt = this.currentAgentTranscript.trim();
                if (rescueTxt) {
                  this.pendingTranscriptSync = false;
                  this.savedOnTranscript?.(rescueTxt);
                  this.triggerTextOnlyTts(rescueTxt);
                }
              }
            }, 1200);
          }
          return;
        }

        if (data.type === "turn_complete") {
          this.userUtteranceOpen = false;
          if (data.geo_blocked) {
            this.upstreamGeoBlockedUntil = Date.now() + 300_000;
          }
          if (isStaleClientTurn) {
            return;
          }
          if (data.edge_upgrade && this.edgeUpgradeObservers.size > 0) {
            this.clearPostToolRescueTimer();
            this.clearAudioRescueTimer();
            this.clearTurnWatchdog();
            this.isSpeakingTurn = false;
            this.awaitingNextTurn = true;
            this.pendingTranscriptSync = false;
            this.notifyEdgeUpgrade();
            return;
          }
          if (this.muteUntilNextSend) {
            this.muteUntilNextSend = false;
            this.activeAudioTurnId = null;
            this.audioChunksInTurn = 0;
            this.isSpeakingTurn = false;
            this.awaitingNextTurn = true;
            this.pendingTranscriptSync = false;
            this.clearAudioRescueTimer();
            this.clearTurnWatchdog();
            return;
          }
          audioEngine.flushAudioPlayer();
          this.lastTurnCompletedAt = Date.now();
          this.activeAudioTurnId = null;
          this.activeTranscriptTurnId = null;
          const hadAudio = this.audioChunksInTurn > 0;
          const completedText = this.currentAgentTranscript.trim();
          const emptyEarlyComplete =
            !completedText &&
            !hadAudio &&
            !this.isSpeakingTurn &&
            Date.now() - this.lastTextSentAt < 1800;
          this.audioChunksInTurn = 0;
          this.clearPostToolRescueTimer();
          this.clearAudioRescueTimer();
          this.clearTurnWatchdog();
          this.isSpeakingTurn = false;
          this.awaitingNextTurn = true;
          if (emptyEarlyComplete) {
            this.pendingTranscriptSync = false;
            return;
          }
          if (!hadAudio && completedText && !audioEngine.isSpeaking()) {
            this.pendingTranscriptSync = false;
            this.savedOnTranscript?.(completedText);
            this.triggerTextOnlyTts(completedText);
          } else {
            this.notifyPresenterSpeechEndedWhenIdle();
            if (this.pendingTranscriptSync && completedText) {
              this.pendingTranscriptSync = false;
              this.savedOnTranscript?.(completedText);
            } else if (!completedText && Date.now() - this.lastTextSentAt >= 6000) {
              this.pendingTranscriptSync = false;
              this.savedOnTranscript?.(`Ready whenever you are, ${this.roleHonorific}.`);
            } else {
              this.pendingTranscriptSync = false;
            }
          }
          return;
        }

        if (data.type === "user_transcript" && data.text) {
          this.muteUntilNextSend = false;
          this.interruptedTurnIds.clear();
          this.hasConversationActivity = true;
          if (!this.isSpeakingTurn && this.audioChunksInTurn === 0) {
            this.awaitingNextTurn = true;
          }
          if (this.savedRole === "guest" && data.finished) {
            const awaitingName = /know your name|what(?:'s| is) your name|tell me your name/i.test(
              this.currentAgentTranscript
            );
            const detectedName = extractGuestIntroducedName(data.text, awaitingName);
            if (detectedName) {
              const saved = setRememberedGuestName(detectedName);
              if (saved) this.syncGuestName(saved);
            }
          }
          this.noteUserUtterance(String(data.text), Boolean(data.finished));
          this.savedOnUserTranscript?.(data.text);
          return;
        }

        if (data.type === "interrupted") {
          if (isStaleClientTurn) {
            return;
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("das-cancel-tour"));
          }
          this.clearPostToolRescueTimer();
          this.clearAudioRescueTimer();
          const tId = typeof data.turn_id === "number" ? data.turn_id : null;
          // Ignore delayed interruption packets for an earlier Gemini turn. They must
          // never clear PCM belonging to the currently active response turn.
          if (tId !== null && this.activeAudioTurnId !== null && tId !== this.activeAudioTurnId) {
            return;
          }
          if (tId !== null) {
            this.interruptedTurnIds.add(tId);
            if (this.interruptedTurnIds.size > 40) {
              const first = this.interruptedTurnIds.values().next().value;
              if (first !== undefined) this.interruptedTurnIds.delete(first);
            }
          }
          const wasSpeaking = this.isSpeakingTurn;
          this.activeAudioTurnId = null;
          this.audioChunksInTurn = 0;
          this.cancelTtsFallback();
          if (!wasSpeaking || (!this.currentAgentTranscript && Date.now() - this.lastTextSentAt < 700)) {
            audioEngine.clearAudioQueue();
            return;
          }
          this.clearTurnWatchdog();
          this.isSpeakingTurn = false;
          this.awaitingNextTurn = true;
          audioEngine.clearAudioQueue();
          if (this.currentAgentTranscript) {
            this.savedOnTranscript?.(this.currentAgentTranscript);
          } else {
            this.savedOnInterrupted?.();
          }
          return;
        }

        if (data.type === "error" && data.message) {
          this.clearTurnWatchdog();
          this.isSpeakingTurn = false;
          this.awaitingNextTurn = true;
          console.warn("[DAS] server error:", data.message);
          this.savedOnTranscript?.(DAS_RECONNECTING_MESSAGE);
          return;
        }

        // 3. Render Backend Tool Calls
        if (data.type === "tool_call" && data.name) {
          this.clearTurnWatchdog();
          this.notifyAgentResponse();
          const args = data.args || {};
          this.setToolExecutionDelta(1);
          const sendToolResult = (result: any) => {
            if (!data.call_id || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
            try {
              this.ws.send(
                JSON.stringify({
                  type: "tool_result",
                  call_id: data.call_id,
                  result: typeof result === "object" && result !== null ? result : { result: String(result) },
                })
              );
            } catch (err) { logDebug("agentSocket", err); }
          };

          try {
            // Backend-detected intents arrive without call_id; model-initiated slide changes need a navigation ask.
            if (data.call_id && shouldBlockModelNavigation(data.name, args, this.lastUserUtterance)) {
              sendToolResult({ ...NAV_NOT_REQUESTED });
            } else if (data.name === "control_website" || data.name === "navigate_ui") {
              if (args.action === "guided_tour" && typeof window !== "undefined") {
                const tourSlides = Array.isArray(args.slides) && args.slides.length > 0
                  ? args.slides
                  : ["overview", "resume", "interview", "projects", "analytics", "progress"];
                window.dispatchEvent(
                  new CustomEvent("das-guided-tour", {
                    detail: {
                      slides: tourSlides,
                      intervalMs: Number(args.interval_ms) || 6500,
                    },
                  })
                );
                sendToolResult({ ok: true, tour_started: true, slides: tourSlides });
                return;
              }
              const uiRes = executeWebsiteControl(args as WebsiteControlArgs, this.savedNavigateFn);
              sendToolResult(uiRes || { ok: true, navigated: true });
            } else if (data.name === "select_project_blueprint" || data.name === "open_blueprint") {
              const bpRes = navigateToBlueprintOnScreen(
                String(args.project_id || args.projectId || args.query || args.blueprintNumber || "small"),
                this.savedNavigateFn
              );
              sendToolResult(bpRes);
            } else if (data.name === "update_student_profile") {
              if (typeof window !== "undefined") {
                window.dispatchEvent(
                  new CustomEvent("das-update-profile", {
                    detail: { field: args.field, value: args.value },
                  })
                );
              }
              sendToolResult({ ok: true, updated: true, field: args.field, value: args.value });
            } else if (data.name === "coding_studio_control") {
              const codeRes = await codingStudioController.execute(args);
              sendToolResult(codeRes);
            } else if (data.name === "write_and_compile_code") {
              const compRes = await handleCodeGenerationAndCompiler(args, this.savedOnCodeReady);
              sendToolResult(compRes);
            } else if (data.name === "return_to_dashboard") {
              const retMsg = args.message || `Back on your dashboard, ${this.roleHonorific}.`;
              this.savedOnCodeReady?.(null as any);
              void codingStudioController.execute({ action: "close" });
              sendToolResult({ ok: true, returned_to_dashboard: true, message: retMsg });
            } else if (
              data.name === "click_element" ||
              data.name === "list_clickables" ||
              data.name === "type_text" ||
              data.name === "scroll_page" ||
              data.name === "read_page" ||
              data.name === "navigate_dashboard_tab"
            ) {
              const domRes = runTool(data.name, args, this.savedNavigateFn);
              sendToolResult(domRes);
            }
          } finally {
            this.setToolExecutionDelta(-1);
          }

          if (!this.isSpeakingTurn && this.audioChunksInTurn === 0 && !this.currentAgentTranscript) {
            this.clearPostToolRescueTimer();
            const isCodingTool = data.name === "coding_studio_control" || data.name === "write_and_compile_code";
            const rescueWaitMs = isCodingTool ? 12000 : 7500;
            this.postToolRescueTimer = window.setTimeout(() => {
              this.postToolRescueTimer = null;
              if (
                !this.isSpeakingTurn &&
                this.audioChunksInTurn === 0 &&
                !this.currentAgentTranscript &&
                !audioEngine.isSpeaking()
              ) {
                const doneMsg = isCodingTool
                  ? `Done in the compiler, ${this.roleHonorific}. Tell me what you'd like to run or edit next.`
                  : `Done on screen, ${this.roleHonorific}. What would you like me to walk through next?`;
                this.savedOnTranscript?.(doneMsg);
              }
            }, rescueWaitMs);
          }
          return;
        }

        // 4. Direct Google AI Studio Audio, Synchronized Output/Input Transcription & Text Stream
        const directInputTx = data.serverContent?.inputTranscription?.text;
        if (typeof directInputTx === "string" && directInputTx.trim()) {
          this.clearBargeMuteTimer();
          this.muteUntilNextSend = false;
          this.directMuteNeedsRecovery = false;
          this.hasConversationActivity = true;
          this.noteUserUtterance(directInputTx, false);
          this.savedOnUserTranscript?.(directInputTx.trim());
        }

        const directOutputTx = data.serverContent?.outputTranscription?.text;
        if (typeof directOutputTx === "string" && directOutputTx && !this.muteUntilNextSend && !this.verbatimExpectedText) {
          this.userUtteranceOpen = false;
          this.clearTurnWatchdog();
          this.notifyAgentResponse();
          this.hasConversationActivity = true;
          if (this.awaitingNextTurn) {
            this.currentAgentTranscript = "";
            this.pendingTranscriptSync = false;
            audioEngine.updateLiveTranscript("");
            this.awaitingNextTurn = false;
            this.cancelTtsFallback();
          }
          this.currentAgentTranscript = dedupeLiveTranscript(
            this.currentAgentTranscript + directOutputTx
          );
          audioEngine.updateLiveTranscript(this.currentAgentTranscript);
          presenterEngine.syncFromSpokenText(this.currentAgentTranscript);
          if (this.audioChunksInTurn > 0 || this.isSpeakingTurn || audioEngine.isSpeaking()) {
            this.pendingTranscriptSync = false;
            this.savedOnTranscript?.(this.currentAgentTranscript);
          } else {
            this.pendingTranscriptSync = true;
          }
        }

        const parts = data.serverContent?.modelTurn?.parts;
        if (parts && Array.isArray(parts)) {
          if (this.muteUntilNextSend) return;
          for (const part of parts) {
            if (part.inlineData?.data) {
              if (this.awaitingNextTurn) {
                this.currentAgentTranscript = "";
                audioEngine.updateLiveTranscript("");
                this.awaitingNextTurn = false;
                this.audioChunksInTurn = 0;
              }
              this.hasConversationActivity = true;
              this.lastAudioChunkAt = Date.now();
              this.audioChunksInTurn += 1;
              this.cancelTtsFallback();
              this.clearTurnWatchdog();
              if (!this.verbatimExpectedText) {
                this.notifyAgentResponse();
              }
              if (this.pendingSpeakStartCb) {
                const startCb = this.pendingSpeakStartCb;
                this.pendingSpeakStartCb = null;
                this.pendingSpeakFailCb = null;
                try {
                  startCb();
                } catch (err) { logDebug("agentSocket", err); }
                if (this.muteUntilNextSend) {
                  this.audioChunksInTurn = Math.max(0, this.audioChunksInTurn - 1);
                  return;
                }
              }
              audioEngine.playPcmChunk(part.inlineData.data, 24000);
              if (this.verbatimExpectedText) {
                audioEngine.updateLiveTranscript(this.verbatimExpectedText);
              } else if (this.pendingTranscriptSync && this.currentAgentTranscript) {
                this.pendingTranscriptSync = false;
                this.savedOnTranscript?.(this.currentAgentTranscript);
              }
              if (!this.isSpeakingTurn) {
                this.isSpeakingTurn = true;
                if (!this.currentAgentTranscript && !this.verbatimExpectedText) {
                  this.savedOnTranscript?.("DAS Speaking...");
                }
              }
            }
            if (part.text) {
              this.clearTurnWatchdog();
              this.notifyAgentResponse();
              if (this.awaitingNextTurn) {
                this.currentAgentTranscript = "";
                this.pendingTranscriptSync = false;
                audioEngine.updateLiveTranscript("");
                this.awaitingNextTurn = false;
                if (!this.isSpeakingTurn && this.audioChunksInTurn === 0) {
                  this.audioChunksInTurn = 0;
                }
                this.cancelTtsFallback();
              }
              this.currentAgentTranscript = dedupeLiveTranscript(
                this.currentAgentTranscript + part.text
              );
              audioEngine.updateLiveTranscript(this.currentAgentTranscript);
              if (this.audioChunksInTurn > 0 || this.isSpeakingTurn || audioEngine.isSpeaking()) {
                this.pendingTranscriptSync = false;
                this.savedOnTranscript?.(this.currentAgentTranscript);
              } else {
                this.pendingTranscriptSync = true;
              }
            }
          }
        }

        if (data.serverContent?.turnComplete) {
          this.upstreamRequestInFlight = false;
          const completedVerbatim = this.verbatimExpectedText;
          // If turn completed without any audio chunk ever confirming playback, fail the pending start
          // so callers (e.g. speakTextPuckOrLocal) immediately fall back to HTTP Puck TTS instead of assuming audio played.
          const pendingStartFailed = Boolean(this.pendingSpeakStartCb || this.pendingSpeakFailCb);
          if (pendingStartFailed) {
            this.failPendingSpeakStart();
          }
          this.verbatimExpectedText = null;
          if (this.muteUntilNextSend) {
            this.clearBargeMuteTimer();
            this.muteUntilNextSend = false;
            this.directMuteNeedsRecovery = false;
            this.isSpeakingTurn = false;
            this.awaitingNextTurn = true;
            this.pendingTranscriptSync = false;
            this.audioChunksInTurn = 0;
            this.clearTurnWatchdog();
            return;
          }
          this.clearTurnWatchdog();
          this.isSpeakingTurn = false;
          this.awaitingNextTurn = true;
          const hadAudio = this.audioChunksInTurn > 0;
          const completedText = completedVerbatim || this.currentAgentTranscript.trim();
          this.audioChunksInTurn = 0;
          audioEngine.flushAudioPlayer();
          if (completedVerbatim) {
            this.pendingTranscriptSync = false;
            // No audio ever arrived: speakTextPuckOrLocal is now running its HTTP fallback chain.
            // Don't end the presenter yet; the fallback's own narration/end handling takes over.
            if (!pendingStartFailed) {
              this.notifyPresenterSpeechEndedWhenIdle();
            }
            return;
          }
          if (!hadAudio && completedText && !audioEngine.isSpeaking()) {
            this.pendingTranscriptSync = false;
            this.savedOnTranscript?.(completedText);
            this.triggerTextOnlyTts(completedText);
          } else {
            this.notifyPresenterSpeechEndedWhenIdle();
            if (this.pendingTranscriptSync && completedText) {
              this.pendingTranscriptSync = false;
              this.savedOnTranscript?.(completedText);
            } else if (!this.currentAgentTranscript && Date.now() - this.lastTextSentAt >= 6000) {
              this.savedOnTranscript?.(`DAS Ready. Speak or type your next command, ${this.roleHonorific}!`);
            }
          }
          return;
        }

        if (data.serverContent?.interrupted) {
          this.clearBargeMuteTimer();
          this.muteUntilNextSend = false;
          this.directMuteNeedsRecovery = false;
          this.upstreamRequestInFlight = false;
          this.failPendingSpeakStart();
          this.verbatimExpectedText = null;
          this.clearTurnWatchdog();
          this.audioChunksInTurn = 0;
          this.cancelTtsFallback();
          this.isSpeakingTurn = false;
          this.awaitingNextTurn = true;
          audioEngine.clearAudioQueue();
          if (this.currentAgentTranscript) {
            this.savedOnTranscript?.(this.currentAgentTranscript);
          } else {
            this.savedOnInterrupted?.();
          }
        }

        // 5. Direct Google AI Studio Function Calling Execution & Response Loop
        const fnCalls = data.toolCall?.functionCalls;
        if (fnCalls && Array.isArray(fnCalls)) {
          this.clearTurnWatchdog();
          this.notifyAgentResponse();
          this.setToolExecutionDelta(1);
          const functionResponses = [];

          try {
            for (const fc of fnCalls) {
              const args = fc.args || {};
              let resultMsg = "Executed successfully.";
              this.userUtteranceOpen = false;

              if (shouldBlockModelNavigation(fc.name, args, this.lastUserUtterance)) {
                resultMsg = JSON.stringify(NAV_NOT_REQUESTED);
              } else if (fc.name === "control_website" || fc.name === "navigate_ui") {
                if (args.action === "guided_tour" && typeof window !== "undefined") {
                  const tourSlides =
                    Array.isArray(args.slides) && args.slides.length > 0
                      ? args.slides
                      : ["overview", "resume", "interview", "projects", "analytics", "progress"];
                  window.dispatchEvent(
                    new CustomEvent("das-guided-tour", {
                      detail: {
                        slides: tourSlides,
                        intervalMs: Number(args.interval_ms) || 6500,
                      },
                    })
                  );
                  resultMsg = JSON.stringify({ ok: true, tour_started: true, slides: tourSlides });
                } else {
                  const uiRes = executeWebsiteControl(args as WebsiteControlArgs, this.savedNavigateFn);
                  resultMsg = JSON.stringify(uiRes || { ok: true, navigated: true });
                }
              } else if (fc.name === "select_project_blueprint" || fc.name === "open_blueprint") {
                resultMsg = JSON.stringify(
                  navigateToBlueprintOnScreen(
                    String(args.project_id || args.projectId || args.query || args.blueprintNumber || "small"),
                    this.savedNavigateFn
                  )
                );
              } else if (fc.name === "update_student_profile") {
                if (typeof window !== "undefined") {
                  window.dispatchEvent(
                    new CustomEvent("das-update-profile", {
                      detail: { field: args.field, value: args.value },
                    })
                  );
                }
                resultMsg = JSON.stringify({ ok: true, updated: true, field: args.field, value: args.value });
              } else if (fc.name === "coding_studio_control") {
                resultMsg = JSON.stringify(await codingStudioController.execute(args));
              } else if (fc.name === "write_and_compile_code") {
                resultMsg = JSON.stringify(
                  await handleCodeGenerationAndCompiler(args, this.savedOnCodeReady)
                );
              } else if (fc.name === "return_to_dashboard") {
                const retMsg = args.message || `Okay ${this.roleHonorific}, returning to your dashboard.`;
                this.savedOnCodeReady?.(null as any);
                void codingStudioController.execute({ action: "close" });
                resultMsg = "Returned to dashboard successfully.";
                this.savedOnTranscript?.(retMsg);
                if (this.audioChunksInTurn === 0 && !audioEngine.isSpeaking()) {
                  this.triggerTextOnlyTts(retMsg);
                }
              } else if (
                fc.name === "click_element" ||
                fc.name === "list_clickables" ||
                fc.name === "type_text" ||
                fc.name === "scroll_page" ||
                fc.name === "read_page" ||
                fc.name === "navigate_dashboard_tab"
              ) {
                resultMsg = JSON.stringify(runTool(fc.name, args, this.savedNavigateFn));
              }

              functionResponses.push({
                id: fc.id,
                name: fc.name,
                response: { output: resultMsg },
              });
            }
          } finally {
            this.setToolExecutionDelta(-1);
          }

          if (this.ws && this.ws.readyState === WebSocket.OPEN && functionResponses.length > 0) {
            this.ws.send(
              JSON.stringify({
                toolResponse: {
                  functionResponses,
                },
              })
            );
          }
        }
      } catch (err) {
        console.error("WS Message Parse Error:", err);
      }
    };

    ws.onerror = () => {
      if (mySeq !== this.connSeq) return;
      this.isConnected = false;
      this.savedOnStatusChange?.(false);
      this.savedOnTranscript?.("Connecting to DAS Core...");
    };

    ws.onclose = (e) => {
      if (mySeq !== this.connSeq) return;
      // If the connection drops before any assistant transcript arrives, replay
      // the unanswered user text once after reconnect instead of silently losing it.
      if (
        this.lastUnansweredText &&
        !this.currentAgentTranscript.trim() &&
        !this.pendingTexts.includes(this.lastUnansweredText)
      ) {
        this.pendingTexts.unshift(this.lastUnansweredText);
        this.clearTurnWatchdog();
      }
      this.isConnected = false;
      this.isSpeakingTurn = false;
      this.activeAudioTurnId = null;
      this.audioChunksInTurn = 0;
      this.awaitingNextTurn = true;
      this.failPendingSpeakStart();
      this.verbatimExpectedText = null;
      this.savedOnStatusChange?.(false);
      if (this.renderPingTimer) {
        window.clearInterval(this.renderPingTimer);
        this.renderPingTimer = null;
      }
      if (this.connectTimeoutTimer) {
        window.clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      if (e.reason && e.code !== 1012 && !/refreshing live session/i.test(e.reason)) {
        // Never surface raw upstream close reasons; prefer the confirmation of an on-screen action that already ran.
        console.warn("[DAS] Live socket closed:", e.code, e.reason);
        this.savedOnTranscript?.(
          getRecentClientActionReply() || `Reconnecting live voice, ${this.roleHonorific}. You can keep typing.`
        );
      }

      // Only cool down Direct Google Live if initial handshake failed or protocol/auth rejected (1008/1007/1002).
      // Normal idle/network drops (1006/1000/1001) after setupComplete immediately mint a fresh ephemeral token and stay on Direct Live!
      if (
        this.isDirectGoogle &&
        (!completedSetup || e.code === 1008 || e.code === 1007 || e.code === 1002)
      ) {
        this.ws = null;
        this.retryDirectLiveAfterHandshakeFailure(mySeq);
        return;
      }

      // Auto-reconnect so 2nd, 3rd, 50th question auto-reconnects seamlessly (skip spinning hidden background tabs)
      if (!this.manualClose) {
        if (
          typeof document !== "undefined" &&
          document.visibilityState === "hidden" &&
          !this.lastUnansweredText
        ) {
          return;
        }
        if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = window.setTimeout(() => {
          this.ws = null;
          this.connect(
            this.savedRole,
            this.savedOnTranscript,
            this.savedOnStatusChange,
            this.savedNavigateFn,
            this.savedOnUserTranscript,
            this.savedOnInterrupted,
            this.savedOnCodeReady
          );
        }, 1000);
      }
    };
  }

  private flushPendingMessages() {
    if (this.preConnectAudioQueue.length > 6) {
      this.preConnectAudioQueue = this.preConnectAudioQueue.slice(-6);
    }
    while (this.preConnectAudioQueue.length > 0) {
      const chunk = this.preConnectAudioQueue.shift();
      if (chunk) this.sendAudioChunk(chunk);
    }
    while (this.pendingTexts.length > 0) {
      const nextText = this.pendingTexts.shift();
      if (nextText) {
        this.armTurnWatchdog(nextText);
        this.sendImmediateText(nextText);
      }
    }
  }

  private clearTurnWatchdog() {
    if (this.turnWatchdogTimer) {
      window.clearTimeout(this.turnWatchdogTimer);
      this.turnWatchdogTimer = null;
    }
    this.lastUnansweredText = null;
    this.lastUnansweredSetAt = 0;
    this.watchdogRetriedForText = false;
  }

  private armTurnWatchdog(text: string) {
    if (this.turnWatchdogTimer) {
      window.clearTimeout(this.turnWatchdogTimer);
    }
    this.lastUnansweredText = text;
    this.lastUnansweredSetAt = Date.now();
    this.turnWatchdogTimer = window.setTimeout(() => {
      this.turnWatchdogTimer = null;
      if (
        this.lastUnansweredText !== text ||
        this.isSpeakingTurn ||
        audioEngine.isSpeaking() ||
        this.audioChunksInTurn > 0 ||
        this.currentAgentTranscript
      ) {
        return;
      }

      if (!this.watchdogRetriedForText) {
        this.watchdogRetriedForText = true;
        this.pendingTexts = [text];
        this.savedOnTranscript?.(`Refreshing live connection and retrying, ${this.roleHonorific}...`);
        this.forceReconnectNow();
      } else {
        this.lastUnansweredText = null;
        this.lastUnansweredSetAt = 0;
        this.watchdogRetriedForText = false;
        this.savedOnTranscript?.(`Live session timed out, ${this.roleHonorific}. Please try sending your message again.`);
      }
    }, 8500);
  }

  private forceReconnectNow() {
    if (this.manualClose) return;
    // Keep a request that has not produced any transcript so a transient socket
    // drop does not silently discard the user's turn. Never replay after partial output.
    if (
      this.lastUnansweredText &&
      !this.currentAgentTranscript.trim() &&
      !this.pendingTexts.includes(this.lastUnansweredText)
    ) {
      this.pendingTexts.unshift(this.lastUnansweredText);
      this.clearTurnWatchdog();
    }
    this.connSeq++;
    this.isConnected = false;
    this.isSpeakingTurn = false;
    this.activeAudioTurnId = null;
    this.audioChunksInTurn = 0;
    this.awaitingNextTurn = true;
    this.clearPostToolRescueTimer();
    this.clearAudioRescueTimer();
    this.savedOnStatusChange?.(false);
    if (this.renderPingTimer) {
      window.clearInterval(this.renderPingTimer);
      this.renderPingTimer = null;
    }
    this.closeExistingSocketOnly();
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(
        this.savedRole,
        this.savedOnTranscript,
        this.savedOnStatusChange,
        this.savedNavigateFn,
        this.savedOnUserTranscript,
        this.savedOnInterrupted,
        this.savedOnCodeReady
      );
    }, 250);
  }

  public warmup() {
    if (this.isDirectGoogle) return;
    const now = Date.now();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) {
      this.pendingWarmup = true;
      return;
    }
    if (now - this.lastWarmupAt < 20000) return;
    this.lastWarmupAt = now;
    this.pendingWarmup = false;
    try {
      this.ws.send(JSON.stringify({ type: "warmup" }));
    } catch (err) { logDebug("agentSocket", err); }
  }

  public sendAudioChunk(base64Pcm: string) {
    this.activeClientTurnId = 0;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) {
      if (this.preConnectAudioQueue.length >= 6) {
        this.preConnectAudioQueue.shift();
      }
      this.preConnectAudioQueue.push(base64Pcm);
      return;
    }
    if (this.ws.bufferedAmount > 96 * 1024) return;

    if (this.isDirectGoogle) {
      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: base64Pcm,
            },
          },
        })
      );
    } else {
      this.ws.send(JSON.stringify({ type: "audio", pcm_base64: base64Pcm }));
    }
  }

  public sendFallbackAudioEndIfNeeded() {
    if (!this.isDirectGoogle && this.isSocketConnected && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "audio_stream_end", final: false }));
    }
  }

  public sendAudioStreamEnd() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) return;
    if (this.isDirectGoogle) {
      this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    } else {
      this.ws.send(JSON.stringify({ type: "audio_stream_end", final: true }));
    }
  }

  public sendPageContext(context: Record<string, any>) {
    this.latestPageContext = context;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected || this.isDirectGoogle) return;
    try {
      this.ws.send(JSON.stringify({ type: "page_context", context }));
    } catch (err) { logDebug("agentSocket", err); }
  }

  public sendFriendlyAudioHint(issue: string, device: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) return;
    if (this.isSpeakingTurn || audioEngine.isSpeaking()) return;
    if (this.isDirectGoogle) {
      this.sendImmediateText(
        `Friendly audio notice (${issue} on ${device}): tell ${this.roleHonorific} kindly like a friend that their voice sounds very quiet or muffled and suggest raising volume or checking their earphones/buds.`
      );
    } else {
      try {
        this.ws.send(JSON.stringify({ type: "friendly_audio_hint", issue, device }));
      } catch (err) { logDebug("agentSocket", err); }
    }
  }

  public askCoach(query: string, pageContext?: Record<string, any>) {
    if (!query.trim()) return;
    if (pageContext) {
      this.sendPageContext(pageContext);
    }
    this.sendTextCommand(query);
  }

  public cancelPendingVerbatim(expectedSeq?: number) {
    if (expectedSeq !== undefined && expectedSeq !== this.verbatimTurnSeq) {
      return;
    }
    this.clearBargeMuteTimer();
    this.muteUntilNextSend = true;
    this.verbatimExpectedText = null;
    this.pendingSpeakStartCb = null;
    this.pendingSpeakFailCb = null;
    this.isSpeakingTurn = false;
    this.awaitingNextTurn = true;
  }

  public interruptByUser() {
    this.muteActiveTurn(false);
    this.lastUnansweredText = null;
    this.lastUnansweredSetAt = 0;
    if (!this.isDirectGoogle && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: "interrupt" }));
      } catch {
        // Ignore transient socket close during interrupt
      }
    }
    // Short failsafe for Render WS (which receives explicit interrupt); Direct Live relies on
    // muteActiveTurn's recovery timer so unfinished cancelled audio is never admitted early.
    if (!this.isDirectGoogle) {
      this.clearBargeMuteTimer();
      this.bargeMuteTimer = window.setTimeout(() => {
        this.bargeMuteTimer = null;
        this.muteUntilNextSend = false;
      }, 650);
    }
  }


  public speakVerbatim(
    text: string,
    mode = "coach_read",
    onPlaybackStart?: () => void,
    onPlaybackFailed?: () => void,
    preservePendingSpeak = false
  ): number {
    const mySeq = ++this.verbatimTurnSeq;
    const cleaned = text.trim();
    if (!cleaned) {
      onPlaybackFailed?.();
      return mySeq;
    }
    this.failPendingSpeakStart();
    this.clearBargeMuteTimer();
    this.muteUntilNextSend = false;
    this.directMuteNeedsRecovery = false;
    this.cancelTtsFallback();
    this.audioChunksInTurn = 0;
    this.activeTranscriptTurnId = null;
    this.currentAgentTranscript = "";
    this.pendingTranscriptSync = false;
    this.isSpeakingTurn = false;
    this.awaitingNextTurn = false;
    this.pendingSpeakStartCb = onPlaybackStart || null;
    this.pendingSpeakFailCb = onPlaybackFailed || null;
    this.verbatimExpectedText = this.isDirectGoogle ? cleaned : null;
    audioEngine.unlockAudio();
    audioEngine.clearAudioQueue(!preservePendingSpeak);

    if (!this.isSocketConnected || !this.ws) {
      this.verbatimExpectedText = null;
      this.failPendingSpeakStart();
      return mySeq;
    }

    try {
      if (this.isDirectGoogle) {
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              text: `[SAY ALOUD VERBATIM IN YOUR CALM, WARM, UNHURRIED NATURAL MALE PUCK VOICE — DO NOT RUSH, ADD EXTRA WORDS, OR CALL TOOLS]: "${cleaned}"`,
            },
          })
        );
      } else {
        this.ws.send(JSON.stringify({ type: "speak_verbatim", text: cleaned, mode }));
      }
      this.upstreamRequestInFlight = true;
    } catch {
      this.verbatimExpectedText = null;
      this.failPendingSpeakStart();
    }
    return mySeq;
  }

  public sendTextCommand(text: string) {
    if (!text.trim()) return;
    this.lastUserUtterance = text.trim();
    this.userUtteranceOpen = false;
    this.verbatimTurnSeq++;
    this.verbatimExpectedText = null;
    this.failPendingSpeakStart();
    this.clearBargeMuteTimer();
    this.muteUntilNextSend = false;
    this.directMuteNeedsRecovery = false;
    this.interruptedTurnIds.clear();
    this.activeClientTurnId = ++this.clientTurnSeq;
    this.clearPostToolRescueTimer();
    this.clearAudioRescueTimer();
    this.cancelTtsFallback();
    this.audioChunksInTurn = 0;
    this.activeTranscriptTurnId = null;
    this.currentAgentTranscript = "";
    this.pendingTranscriptSync = false;
    this.isSpeakingTurn = false;
    this.awaitingNextTurn = false;
    audioEngine.unlockAudio();
    audioEngine.clearAudioQueue();

    const q = text.toLowerCase().trim();
    if (
      q.includes("return to your dashboard") ||
      q.includes("return to dashboard") ||
      q.includes("dashboard ki vellu") ||
      q.includes("close compiler") ||
      q.includes("close code")
    ) {
      this.savedOnCodeReady?.(null as any);
      this.savedOnTranscript?.(`Okay ${this.roleHonorific}, returning to your dashboard.`);
    }

    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.pendingTexts = [text];
      this.watchdogRetriedForText = false;
      this.armTurnWatchdog(text);
      this.closeExistingSocketOnly();
      this.connect(
        this.savedRole,
        this.savedOnTranscript,
        this.savedOnStatusChange,
        this.savedNavigateFn,
        this.savedOnUserTranscript,
        this.savedOnInterrupted,
        this.savedOnCodeReady
      );
      return;
    }

    if (!this.isConnected || this.ws.readyState !== WebSocket.OPEN) {
      this.pendingTexts = [text];
      this.watchdogRetriedForText = false;
      this.armTurnWatchdog(text);
      return;
    }

    this.pendingTexts = [];
    this.watchdogRetriedForText = false;
    this.armTurnWatchdog(text);
    this.sendImmediateText(text);
  }

  private sendImmediateText(text: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    this.hasConversationActivity = true;
    this.lastTextSentAt = Date.now();
    try {
      if (this.isDirectGoogle) {
        const ctx =
          this.latestPageContext ||
          (typeof window !== "undefined" ? (window as any).__DAS_PAGE_CONTEXT__ : null);
        const ctxParts = buildDirectScreenContextParts(ctx);
        const enrichedText =
          ctxParts.length > 0 ? `[Active Screen: ${ctxParts.join(", ")}]\n${text}` : text;
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              text: enrichedText,
            },
          })
        );
      } else {
        this.ws.send(JSON.stringify({ type: "text", text, client_turn_id: this.activeClientTurnId }));
      }
      this.upstreamRequestInFlight = true;
    } catch {
      this.pendingTexts.push(text);
      this.forceReconnectNow();
    }
  }

  public syncGuestName(name: string) {
    const clean = (name || "").trim();
    if (!clean) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        if (this.isDirectGoogle) {
          this.sendImmediateText(
            `SYSTEM MEMORY UPDATE: The guest visitor's name is '${clean}'. Remember it permanently, address them warmly as '${clean}', and NEVER ask for their name again.`
          );
        } else {
          this.ws.send(JSON.stringify({ type: "guest_identity", name: clean }));
        }
      } catch (err) { logDebug("agentSocket", err); }
    }
  }

  public switchRole(role: UserHonorificRole) {
    this.currentRole = role;
    this.savedRole = role;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const savedGuest = role === "guest" ? getRememberedGuestName() : "";
      if (this.isDirectGoogle) {
        this.sendImmediateText(
          role === "boss"
            ? "You are now speaking with your creator Bommali Dileep. Address him warmly as Boss."
            : role === "madam"
              ? "You are now speaking with a lady guest. Address her politely as Madam."
              : role === "guest"
                ? savedGuest
                  ? `You are speaking with guest visitor '${savedGuest}'. Address them warmly as '${savedGuest}' and NEVER ask their name again.`
                  : "You are speaking with a welcome guest visitor. Ask their name once politely if unknown, then remember it permanently."
                : "You are now speaking with a gentleman guest. Address him politely as Sir."
        );
      } else {
        this.ws.send(JSON.stringify({ type: "role_switch", role, name: savedGuest }));
      }
    }
  }

  public reconnectForAccountSwitch(role: UserHonorificRole) {
    this.currentRole = role;
    this.savedRole = role;
    this.hasConversationActivity = false;
    this.pendingTexts = [];
    this.pendingWarmup = true;
    this.lastWarmupAt = 0;
    this.clearPostToolRescueTimer();
    this.clearAudioRescueTimer();
    this.cancelTtsFallback();
    this.clearTurnWatchdog();
    if (this.manualClose || !this.savedOnTranscript) return;
    this.forceReconnectNow();
  }

  public disconnect() {
    this.manualClose = true;
    this.directLiveRetryCount = 0;
    this.directLiveModelIndex = 0;
    this.directLiveNextKeyIndex = 0;
    this.connSeq++;
    this.activeAudioTurnId = null;
    this.audioChunksInTurn = 0;
    this.pendingTranscriptSync = false;
    this.failPendingSpeakStart();
    this.verbatimExpectedText = null;
    this.clearPostToolRescueTimer();
    this.clearAudioRescueTimer();
    this.cancelTtsFallback();
    this.clearTurnWatchdog();
    this.closeExistingSocketOnly();
    audioEngine.stopMicCapture();
    audioEngine.clearAudioQueue();
    this.preConnectAudioQueue = [];
    this.pendingTexts = [];
    this.isConnected = false;
    this.isSpeakingTurn = false;
    this.awaitingNextTurn = false;
    this.hasConversationActivity = false;
    this.lastAudioChunkAt = 0;
    this.pendingTranscriptSync = false;
    this.savedOnStatusChange?.(false);
  }
}

export const dasSocket = new DasAgentSocket();
if (typeof window !== "undefined") {
  (window as any).dasSocket = dasSocket;
}
