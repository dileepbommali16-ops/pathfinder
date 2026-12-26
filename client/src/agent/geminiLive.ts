import { PRIMARY_LIVE_MODEL } from "./liveModels";
import { logDebug } from "@/lib/log";
import { apiFetch } from "@/lib/apiClient";
import { getToken } from "@/lib/apiClient";
// client/src/agent/geminiLive.ts
import { API_BASE, getSessionId } from "@/lib/apiClient";
import { audioEngine } from "./audioIO";
import { dasSocket } from "./agentSocket";
import {
  executeWebsiteControl,
  extractRequestedSlides,
  getOfflineSlideExplanation,
  type VoicePipelineStage
} from "./toolRunner";

export interface GeminiLiveCallbacks {
  onAudioChunk?: (base64Pcm24k: string) => void;
  onInterrupted?: () => void;
  onTranscript?: (text: string, role: "user" | "agent") => void;
  onToken?: (fullText: string, delta?: string) => void;
  onToolCall?: (name: string, args: Record<string, any>) => void;
  onStageChange?: (stage: VoicePipelineStage) => void;
  onStatusChange?: (status: "connecting" | "connected" | "disconnected" | "error") => void;
}

const ENV = import.meta.env as Record<string, string | undefined>;
// Primary Gemini 4 Live (server-managed ephemeral token flow via /api/edge-live-token)
const rawLive = ENV.VITE_GEMINI_LIVE_MODEL?.trim() || "";
const LIVE_MODEL =
  rawLive && !rawLive.includes("2.0-flash-exp")
    ? rawLive
    : PRIMARY_LIVE_MODEL;

type MicUi = "off" | "connecting" | "listening" | "speaking" | "thinking";

/* ------------------------------------------------------------------ */
/* Boss (Dileep Bommali) vs Sir (Stakeholders / Friends / Guests)      */
import { getUserRole, HonorificTitle, toHonorificKey } from "@/lib/auth";

/* ------------------------------------------------------------------ */
/*  User Role / Honorific Detection (Boss = Dileep, Madam, Sir, Guest) */
/* ------------------------------------------------------------------ */
function resolveUserHonorific(): { honorific: HonorificTitle; isBoss: boolean } {
  if (typeof window === "undefined") return { honorific: "Guest", isBoss: false };
  try {
    const honorific = getUserRole();
    return { honorific, isBoss: honorific === "Boss" };
  } catch (err) { logDebug("geminiLive", err); }
  return { honorific: "Guest", isBoss: false };
}

export const GEMINI_LIVE_MODEL = LIVE_MODEL;

export class PathfinderGeminiLive {
  private session: any = null;
  private cb: GeminiLiveCallbacks = {};

  private handsFreeActive = false;
  private isAgentSpeaking = false;

  // Mic (16kHz PCM)
  private micStream: MediaStream | null = null;
  private micCtx: AudioContext | null = null;
  private micNode: ScriptProcessorNode | null = null;
  private lastExternalMic = 0;

  // Speaker (24kHz PCM - Puck Only)
  private outCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private nextPlayTime = 0;
  private playing: AudioBufferSourceNode[] = [];

  constructor() {
    if (typeof window !== "undefined") {
      // Clean up any legacy floating mic button
      document.getElementById("das-handsfree-voice-btn")?.remove();
    }
  }

  /* ---------------- Left-Side Floating Mic Button (Replaced by AgentLayout) ---------------- */
  private mountHandsFreeMicButton() {
    // Replaced by clean reactive UI in AgentLayout
  }

  private updateMicButtonUI(_state: MicUi) {
    // Replaced by clean reactive UI in AgentLayout
  }

  /* ---------------- Speaker (24kHz Gemini Live Puck Audio) ---------------- */
  private ensureOut() {
    if (!this.outCtx || this.outCtx.state === "closed") {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.outCtx = new AudioCtx({ sampleRate: 24000 });
      this.analyser = this.outCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.connect(this.outCtx.destination);
    }
    if (this.outCtx.state === "suspended") void this.outCtx.resume();
  }

  public getAnalyser(): AnalyserNode | null {
    this.ensureOut();
    return this.analyser;
  }

  private playChunk(b64: string) {
    this.ensureOut();
    const ctx = this.outCtx!;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer);
    const f32 = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) f32[i] = pcm[i] / 32768;

    const buf = ctx.createBuffer(1, f32.length, 24000);
    buf.copyToChannel(f32, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.analyser!);
    this.nextPlayTime = Math.max(this.nextPlayTime, ctx.currentTime);
    src.start(this.nextPlayTime);
    this.nextPlayTime += buf.duration;
    this.playing.push(src);
    src.onended = () => {
      this.playing = this.playing.filter((s) => s !== src);
      if (this.playing.length === 0) {
        this.isAgentSpeaking = false;
        if (this.handsFreeActive) this.updateMicButtonUI("listening");
      }
    };
  }

  private stopPlayback() {
    this.playing.forEach((s) => {
      try {
        s.stop();
      } catch (err) { logDebug("geminiLive", err); }
    });
    this.playing = [];
    this.nextPlayTime = 0;
    this.isAgentSpeaking = false;
  }

  /* ---------------- Mic (16kHz PCM Direct to WebSocket) ---------------- */
  private async startMic() {
    if (this.micStream) return;
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    this.micCtx = new AudioCtx({ sampleRate: 16000 });
    const source = this.micCtx.createMediaStreamSource(this.micStream);
    this.micNode = this.micCtx.createScriptProcessor(2048, 1, 1);
    this.micNode.onaudioprocess = (e) => {
      if (!this.session || this.isAgentSpeaking) return;
      if (Date.now() - this.lastExternalMic < 1500) return;
      const f = e.inputBuffer.getChannelData(0);
      const i16 = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) {
        const v = Math.max(-1, Math.min(1, f[i]));
        i16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      const u8 = new Uint8Array(i16.buffer);
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      try {
        this.session.sendRealtimeInput({
          audio: { data: btoa(s), mimeType: "audio/pcm;rate=16000" }
        });
      } catch (err) { logDebug("geminiLive", err); }
    };
    source.connect(this.micNode);
    this.micNode.connect(this.micCtx.destination);
  }

  private stopMic() {
    try {
      this.micNode?.disconnect();
    } catch (err) { logDebug("geminiLive", err); }
    this.micNode = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    try {
      void this.micCtx?.close();
    } catch (err) { logDebug("geminiLive", err); }
    this.micCtx = null;
  }

  /* ---------------- Hands-Free Voice Control ---------------- */
  public async startHandsFreeVoice() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("das-toggle-mic"));
  }

  public stopHandsFreeVoice() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("das-toggle-mic"));
  }

  /* ---------------- Server-Side Persistent WebSocket Connection ---------------- */
  async connect(callbacks?: GeminiLiveCallbacks) {
    if (callbacks) this.cb = callbacks;
    const { honorific } = resolveUserHonorific();
    const role = toHonorificKey(honorific);
    this.cb.onStatusChange?.("connecting");

    dasSocket.connect(
      role,
      (text: string) => {
        this.cb.onTranscript?.(text, "agent");
        this.cb.onToken?.(text);
      },
      (connected: boolean) => {
        this.cb.onStatusChange?.(connected ? "connected" : "disconnected");
      },
      (path: string) => {
        if (typeof window !== "undefined" && typeof path === "string" && path.startsWith("/") && !path.startsWith("//")) {
          window.location.href = path;
        }
      }
    );
    return dasSocket;
  }

  private readAuthToken(): string {
    if (typeof window === "undefined") return "";
    try {
      return getToken();
    } catch (err) {
      console.warn("[DAS] Unable to read session token:", err);
      return "";
    }
  }

  private async requestServerChat(
    queryPrompt: string,
    honorific: HonorificTitle,
    isBoss: boolean,
    history?: Array<{ role: string; content: string }>,
    signal?: AbortSignal
  ): Promise<string> {
    const canUseSameOriginEdge =
      typeof window !== "undefined" &&
      !ENV.DEV &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      );

    const token = this.readAuthToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Session-ID": getSessionId(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };

    const endpoints = [
      ...(canUseSameOriginEdge
        ? [
          {
            url: "/api/edge-chat",
            body: {
              message: queryPrompt,
              history,
              page_context: { honorific, isBoss },
            },
          },
        ]
        : []),
      {
        url: `${API_BASE}/api/chat`,
        body: {
          message: queryPrompt,
          history,
          user_context: { honorific, isBoss },
        },
      },
    ];

    for (const endpoint of endpoints) {
      if (signal?.aborted) break;
      try {
        const res = await apiFetch(endpoint.url, {
          method: "POST",
          headers,
          signal,
          body: JSON.stringify(endpoint.body),
        });
        if (!res.ok) continue;
        const data = await res.json();
        const text =
          (typeof data?.reply === "string" && data.reply.trim()) ||
          (typeof data?.message === "string" && data.message.trim()) ||
          (typeof data?.text === "string" && data.text.trim()) ||
          "";
        if (text) return text;
      } catch (err) {
        if (signal?.aborted) break;
        console.warn(`[DAS] Server chat proxy (${endpoint.url}) notice:`, err);
      }
    }
    return "";
  }

  /* ---------------- Speak strictly via Gemini Puck 24kHz Audio ---------------- */
  private async speakAloud(text: string): Promise<boolean> {
    const clean = text.replace(/[*#_`~]/g, "").trim();
    if (!clean) return false;
    try {
      // Await the shared Puck-only PCM pipeline. Do not report success merely because
      // a fire-and-forget speaker call was issued; callers use this result for recovery.
      return await audioEngine.speakTextPuckOrLocal(clean, API_BASE);
    } catch (error) {
      console.error("[DAS] Gemini Puck playback failed:", error);
      return false;
    }
  }

  async speakText(text: string): Promise<boolean> {
    return await this.speakAloud(text);
  }

  /* ---------------- Typed Command Bar Turn ---------------- */
  async sendTurn(
    userText: string,
    options?: {
      systemPrompt?: string;
      speakAudio?: boolean;
      history?: Array<{ role: string; content: string }>;
      signal?: AbortSignal;
      muteAudio?: boolean;
      callbacks?: GeminiLiveCallbacks;
      onToken?: (fullText: string, delta?: string) => void;
      onToolCall?: (name: string, args: Record<string, any>) => void;
      onStageChange?: (stage: VoicePipelineStage) => void;
    }
  ): Promise<string> {
    const { honorific, isBoss } = resolveUserHonorific();
    const trimmed = userText.trim();
    const shouldSpeak = options?.speakAudio !== false && !options?.muteAudio;
    const emit = (t: string) => {
      options?.onToken?.(t, t);
      options?.callbacks?.onToken?.(t, t);
    };

    this.stopPlayback();

    // Smart Response + Tool Execution
    options?.onStageChange?.("thinking");
    let replyText = "";
    const requestedSlides = extractRequestedSlides(trimmed);
    const offlineSlideReply =
      requestedSlides.length === 1 ? getOfflineSlideExplanation(requestedSlides[0]) : "";

    try {
      // Typed AI Coach messages do not pass through the WebSocket slide-command parser.
      // Reuse the existing website controller so an explicit slide request still navigates
      // immediately, even when Gemini text generation is unavailable.
      if (requestedSlides.length === 1) {
        const navigation = executeWebsiteControl({
          action: "navigate",
          route: requestedSlides[0],
        });
        if (!navigation.ok) {
          console.warn("[DAS] Local slide navigation did not complete:", navigation.explain);
        }
      }

      replyText = await this.requestServerChat(
        trimmed,
        honorific,
        isBoss,
        options?.history,
        options?.signal
      );

      if (
        offlineSlideReply &&
        (!replyText ||
          /My live external search\/LLM connection is temporarily unavailable/i.test(replyText))
      ) {
        replyText = offlineSlideReply;
      }

      if (!replyText) {
        replyText = "I could not reach the server just now. Please try again in a few seconds.";
      }



    } catch (e: any) {
      console.error("[DAS] sendTurn error:", e);
      if (offlineSlideReply) {
        replyText = offlineSlideReply;


      } else {
        replyText = "I could not reach the server just now. Please try again in a few seconds.";
      }


    }

    emit(replyText);
    options?.onStageChange?.("speaking");
    if (shouldSpeak) {
      const played = await this.speakAloud(replyText);
      if (!played) {
        console.warn("[DAS] Reply text was generated, but Gemini Puck audio could not be played.");
        options?.callbacks?.onStatusChange?.("error");
      }
    }
    return replyText;
  }

  sendMicAudio(base64Pcm16k: string) {
    if (!this.session) return;
    this.lastExternalMic = Date.now();
    this.session.sendRealtimeInput({
      audio: { data: base64Pcm16k, mimeType: "audio/pcm;rate=16000" }
    });
  }

  disconnect() {
    this.stopHandsFreeVoice();
    if (this.session) {
      try {
        this.session.close();
      } catch (err) { logDebug("geminiLive", err); }
      this.session = null;
    }
  }
}

export const geminiLive = new PathfinderGeminiLive();