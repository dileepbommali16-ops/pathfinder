import { apiFetch } from "@/lib/apiClient";
import { logDebug } from "@/lib/log";
/**
 * audioIO.ts - Unified Gemini Puck Voice Audio I/O & 3D Lip-Sync Analyser
 * - Gapless sample-accurate 24kHz PCM playback for Gemini Live native Puck audio chunks (`playAudioChunk`).
 * - Strictly locked Gemini Puck 24kHz male voice synthesis for all spoken replies (`say`) across every account.
 * - Real-time 16kHz PCM microphone capture (`startLiveMicStream`) for Gemini Live (`sendRealtimeInput`).
 * - Web Audio API AnalyserNode (`speaker.level()`) so the 3D Avatar mouth moves at 60 FPS in sync with speech.
 */

import {
  analyzeAcousticFrame,
  buildVisemeTimeline,
  VISEME_PRESETS,
  type VisemeTimeline,
  type VisemeWeights,
} from "./viseme";
import { getToken } from "@/lib/apiClient";


function getPuckTtsHeaders(url: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (!url.includes("/api/edge-tts")) return headers;

  try {
    const token = getToken();

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Guest requests remain allowed when browser storage is unavailable.
  }

  return headers;
}


function clampInt16Sample(value: number): number {
  const scaled = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function encodeFloatPcm16ToWavBlob(float32Data: Float32Array, sampleRate = 24000): Blob {
  const rate = Math.max(8000, Math.round(sampleRate || 24000));
  const dataBytes = float32Data.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < float32Data.length; i++) {
    view.setInt16(44 + i * 2, clampInt16Sample(float32Data[i]), true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

let clearAudioEngineHook: (() => void) | null = null;
let audioEngineSpeakingHook: (() => boolean) | null = null;

export class Speaker {
  private ctxRef: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  private oscNode: OscillatorNode | null = null;
  private gainNode: GainNode | null = null;
  private gen = 0;
  private pending = 0;
  private currentSource?: AudioBufferSourceNode;
  private scheduledPcmSources: Set<AudioBufferSourceNode> = new Set();
  private nextPcmTime = 0;
  private buf = new Uint8Array(512);
  onState?: (speaking: boolean) => void;
  private initialized = false;
  private activeSpeaking = false;
  private pendingGreetingText: string | null = null;
  private simInterval: any = null;
  private deferSpeakTimer: number | null = null;
  private simTimeline: VisemeTimeline | null = null;
  private simStartMs = 0;
  private simEstDurationMs = 0;
  private boundaryCharIndex = -1;
  private boundaryAtMs = 0;

  constructor(
    private getToken: () => string | null = () => null,
    onState?: (speaking: boolean) => void
  ) {
    void this.getToken;
    if (onState) this.onState = onState;
    this.installAutoplayUnlock();
  }

  private installAutoplayUnlock() {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const unlock = () => {
      if (this.ctxRef && this.ctxRef.state === "suspended") {
        this.ctxRef.resume().catch((err) => { logDebug("audioIO", err); });
      }
    };
    window.addEventListener("pointerdown", unlock, { passive: true, once: true });
    window.addEventListener("keydown", unlock, { passive: true, once: true });
    window.addEventListener("touchstart", unlock, { passive: true, once: true });
  }

  private ensureContext(): AudioContext | null {
    if (this.initialized && this.ctxRef) return this.ctxRef;
    if (typeof window === "undefined") return null;
    const AC =
      window.AudioContext ||
      (window as any).webkitAudioContext ||
      (globalThis as any).AudioContext ||
      (globalThis as any).webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctxRef = new AC();
      this.analyser = this.ctxRef.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.24;
      this.analyser.connect(this.ctxRef.destination);
      this.initialized = true;
    } catch {
      try {
        this.ctxRef = new AC();
        this.analyser = this.ctxRef.createAnalyser();
        this.analyser.fftSize = 512;
        this.analyser.smoothingTimeConstant = 0.24;
        this.analyser.connect(this.ctxRef.destination);
        this.initialized = true;
      } catch {
        this.ctxRef = null;
      }
    }
    return this.ctxRef;
  }

  private async resumeContext() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch (err) { logDebug("audioIO", err); }
    }
  }

  /**
   * Strict Pure Puck Voice Synthesizer & Speech Player:
   * - Routes ALL spoken utterances exclusively through Gemini Puck 24kHz PCM (/api/voice/tts -> Gemini Live Puck).
   * - Strictly disables browser window.speechSynthesis so female or robotic OS voices NEVER play.
   */
  say(raw: string) {
    if (typeof window === "undefined") return;

    // Strict Pure Puck Voice Mode: Cancel and prevent any browser default female/robotic OS voices
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (err) { logDebug("audioIO", err); }
    }

    const beforeDetails = raw.split("|||")[0] || "";
    const text = beforeDetails
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/[*_#`>|~]/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return;

    this.stop(true);
    const apiBase =
      (import.meta as any).env?.VITE_API_BASE_URL ||
      (import.meta as any).env?.VITE_BACKEND_URL ||
      "https://pathfinder-backend-sg.onrender.com";
    void audioEngine.speakTextPuckOrLocal(text, apiBase);
  }

  private stopLipSyncSimulation() {
    if (this.simInterval) {
      clearInterval(this.simInterval);
      this.simInterval = null;
    }
    this.simTimeline = null;
    this.boundaryCharIndex = -1;
    this.buf.fill(0);
  }

  getSpeechViseme(): { weights: VisemeWeights; volume: number } | null {
    if (!this.activeSpeaking || !this.simTimeline) return null;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    let weights: VisemeWeights;
    if (this.boundaryCharIndex >= 0) {
      const subProgress = Math.max(0, Math.min(0.95, (now - this.boundaryAtMs) / 260));
      weights = this.simTimeline.sampleAtCharIndex(this.boundaryCharIndex, subProgress);
    } else {
      const frac = Math.max(0, Math.min(1, (now - this.simStartMs) / Math.max(400, this.simEstDurationMs)));
      weights = this.simTimeline.sampleAtFraction(frac);
    }
    const openEnergy = Math.min(1, Math.max(0, weights.jawOpen * 1.45 + weights.upperUp * 0.65 + weights.stretch * 0.25));
    return { weights, volume: openEnergy };
  }

  streamChunk(chunkText: string) {
    this.say(chunkText);
  }

  /**
   * Gapless sample-accurate 24kHz PCM linear audio streamer for Gemini Live WebSocket chunks.
   */
  async playAudioChunk(base64Pcm: string): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch (err) { logDebug("audioIO", err); }
    }

    let binary: string;
    try {
      binary = window.atob(base64Pcm);
    } catch {
      return;
    }
    const byteLen = binary.length - (binary.length % 2);
    if (byteLen <= 0) return;

    const bytes = new Uint8Array(byteLen);
    for (let i = 0; i < byteLen; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768.0;
    }

    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    if (this.analyser) {
      source.connect(this.analyser);
    } else {
      source.connect(ctx.destination);
    }

    const now = ctx.currentTime;
    if (this.nextPcmTime < now) {
      this.nextPcmTime = now + 0.015;
    }
    const startAt = this.nextPcmTime;
    this.nextPcmTime += buffer.duration;

    this.scheduledPcmSources.add(source);
    this.currentSource = source;
    if (!this.activeSpeaking) {
      this.activeSpeaking = true;
      this.onState?.(true);
    }

    source.onended = () => {
      this.scheduledPcmSources.delete(source);
      if (this.currentSource === source) {
        this.currentSource =
          this.scheduledPcmSources.size > 0
            ? Array.from(this.scheduledPcmSources)[0]
            : undefined;
      }
      if (this.scheduledPcmSources.size === 0 && this.pending === 0) {
        this.activeSpeaking = false;
        this.onState?.(false);
      }
    };

    try {
      source.start(startAt);
    } catch {
      try {
        source.start();
      } catch {
        this.scheduledPcmSources.delete(source);
      }
    }
  }

  get isSpeaking(): boolean {
    return (
      this.activeSpeaking ||
      this.scheduledPcmSources.size > 0 ||
      Boolean(audioEngineSpeakingHook?.())
    );
  }

  /**
   * Captures 16kHz 16-bit mono PCM audio from the user's microphone for Gemini Live WebSocket.
   */
  async startLiveMicStream(
    onPcmBase64: (base64Pcm16k: string) => void
  ): Promise<(() => void) | null> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      return null;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    const AC = window.AudioContext || (window as any).webkitAudioContext;
    const micCtx: AudioContext = new AC();
    if (micCtx.state === "suspended") {
      micCtx.resume().catch((err) => { logDebug("audioIO", err); });
    }
    const inputSampleRate = micCtx.sampleRate;
    const source = micCtx.createMediaStreamSource(stream);
    const processor = micCtx.createScriptProcessor(2048, 1, 1);

    processor.onaudioprocess = (e) => {
      const inputData = e.inputBuffer.getChannelData(0);
      const pcm16 = downsampleTo16k(inputData, inputSampleRate);
      if (pcm16.length === 0) return;
      const uint8 = new Uint8Array(pcm16.buffer);
      let binary = "";
      for (let i = 0; i < uint8.byteLength; i++) {
        binary += String.fromCharCode(uint8[i]);
      }
      onPcmBase64(window.btoa(binary));
    };

    source.connect(processor);
    processor.connect(micCtx.destination);

    return () => {
      try {
        processor.disconnect();
        source.disconnect();
      } catch (err) { logDebug("audioIO", err); }
      stream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      micCtx.close().catch((err) => { logDebug("audioIO", err); });
    };
  }

  stop(clearSharedEngine = true) {
    this.gen++;
    if (clearSharedEngine) {
      clearAudioEngineHook?.();
    }
    if (this.deferSpeakTimer !== null) {
      window.clearTimeout(this.deferSpeakTimer);
      this.deferSpeakTimer = null;
    }
    this.nextPcmTime = 0;
    this.pendingGreetingText = null;
    this.stopLipSyncSimulation();
    this.scheduledPcmSources.forEach((s) => {
      try {
        s.onended = null;
        s.stop();
      } catch (err) { logDebug("audioIO", err); }
    });
    this.scheduledPcmSources.clear();
    try {
      this.currentSource?.stop();
    } catch (err) { logDebug("audioIO", err); }
    this.currentSource = undefined;
    this.pending = 0;
    this.activeSpeaking = false;
    this.onState?.(false);
  }

  level(): number {
    if (
      this.analyser &&
      (this.currentSource || this.scheduledPcmSources.size > 0)
    ) {
      this.analyser.getByteTimeDomainData(this.buf as any);
      let sum = 0;
      const len = this.buf.length;
      for (let i = 0; i < len; i++) {
        const x = (this.buf[i] - 128) / 128;
        sum += x * x;
      }
      const rms = Math.sqrt(sum / len);
      if (rms > 0.015) return Math.min(0.48, rms * 1.8);
    } else if (this.activeSpeaking) {
      let sum = 0;
      const len = Math.min(this.buf.length, 64);
      for (let i = 0; i < len; i++) {
        const x = (this.buf[i] - 128) / 128;
        sum += x * x;
      }
      const rms = Math.sqrt(sum / len);
      if (rms > 0.01) return Math.min(0.45, rms * 1.5);
    }
    return 0;
  }

  clearPlaybackQueue(): void {
    this.stop();
  }

  async initContext(): Promise<AudioContext | null> {
    await this.resumeContext();
    return this.ctxRef ?? null;
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }
}

export function startListening(
  lang: string,
  onInterim: (t: string) => void,
  onFinal: (t: string) => void,
  onEnd: () => void
): (() => void) | null {
  const SR =
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) return null;
  const r = new SR();
  r.lang = lang;
  r.interimResults = true;
  r.continuous = false;
  let finalText = "";
  r.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t;
      else interim += t;
    }
    onInterim(finalText + interim);
  };
  r.onend = () => {
    onEnd();
    if (finalText.trim()) onFinal(finalText.trim());
  };
  r.onerror = () => { };
  r.start();
  return () => r.stop();
}

export const speaker = new Speaker(() => getToken() || null);
export const audioManager = speaker;


export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: MediaDeviceKind;
}

export interface MicSignalStatus {
  rms: number;
  volume: number;
  silentMs: number;
  rawFallbackUsed: boolean;
  deviceLabel: string;
}

export interface VoiceHealthAlert {
  issue: "low_volume" | "dead_accessory_mic";
  deviceLabel: string;
  volumePercent: number;
}

export interface MicCaptureOptions {
  deviceId?: string;
  rawMode?: boolean;
  onSignalStatus?: (status: MicSignalStatus) => void;
  onAutoFallback?: () => void;
  onAutoDeviceSwitch?: (device: MediaDeviceOption) => void;
  onVoiceHealthAlert?: (alert: VoiceHealthAlert) => void;
  shouldSuppressEcho?: () => boolean;
  /** Stream PCM continuously and let Gemini Live's server-side VAD detect utterance boundaries. */
  continuousStream?: boolean;
  onSpeechStart?: () => void;
  onSpeechIdle?: () => void;
  onBargeIn?: () => void;
}

function encodeInt16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 4096) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 4096) as unknown as number[]));
  }
  return window.btoa(chunks.join(""));
}

function downsampleTo16k(
  input: Float32Array,
  inputSampleRate: number,
  adaptiveGain = 1.0,
  gateOpen = true
): Int16Array {
  if (!gateOpen) {
    const outLen = Math.max(1, Math.round(input.length / (inputSampleRate / 16000)));
    return new Int16Array(outLen); // Crisp digital zero silence for instant VAD end-of-turn
  }

  if (inputSampleRate === 16000 && Math.abs(adaptiveGain - 1.0) < 0.01) {
    const output = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return output;
  }

  const sampleRatio = inputSampleRate / 16000;
  const newLength = Math.max(1, Math.round(input.length / sampleRatio));
  const output = new Int16Array(newLength);

  for (let i = 0; i < newLength; i++) {
    let val = 0;
    if (sampleRatio >= 1.25) {
      // Anti-aliased box average over source window preserves vocal consonants cleanly
      const start = Math.floor(i * sampleRatio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * sampleRatio)));
      let acc = 0;
      for (let j = start; j < end; j++) {
        acc += input[j];
      }
      val = acc / (end - start);
    } else {
      const srcIndex = i * sampleRatio;
      const indexFloor = Math.min(input.length - 1, Math.floor(srcIndex));
      const indexCeil = Math.min(input.length - 1, Math.ceil(srcIndex));
      const fraction = srcIndex - indexFloor;
      val = input[indexFloor] * (1 - fraction) + input[indexCeil] * fraction;
    }

    if (adaptiveGain > 1.01) {
      val = Math.tanh(val * adaptiveGain);
    }
    const s = Math.max(-1, Math.min(1, val));
    output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return output;
}

const MIC_WORKLET_CODE = `
class DasMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(2048);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0) return true;
    const numChannels = input.length;
    for (let i = 0; i < ch0.length; i++) {
      let sum = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        sum += (input[ch] && input[ch][i]) || 0;
      }
      this._buffer[this._offset++] = sum / numChannels;
      if (this._offset >= this._buffer.length) {
        const copy = new Float32Array(this._buffer);
        this.port.postMessage(copy.buffer, [copy.buffer]);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("das-mic-processor", DasMicProcessor);
`;

const PCM_PLAYER_WORKLET_CODE = `
class DasPcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 24000 * 60;
    this.ring = new Float32Array(this.cap);
    this.readPos = 0;
    this.writePos = 0;
    this.avail = 0;
    this.srcRate = 24000;
    this.phase = 0;
    this.buffering = true;
    this.turnStarted = false;
    this.waitFrames = 0;
    this.wasActive = false;
    this.drain = false;
    this.gainEnv = 0;
    this.lastOut = 0;
    this.idleEmptySamples = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === "clear") {
        this.readPos = 0;
        this.writePos = 0;
        this.avail = 0;
        this.phase = 0;
        this.buffering = true;
        this.turnStarted = false;
        this.waitFrames = 0;
        this.drain = false;
        this.gainEnv = 0;
        this.lastOut = 0;
        this.idleEmptySamples = 0;
        if (this.wasActive) {
          this.wasActive = false;
          this.port.postMessage({ type: "playing", active: false });
        }
      } else if (m.type === "drain") {
        this.drain = true;
      } else if (m.type === "push" && m.pcm) {
        const samples = new Float32Array(m.pcm);
        if (m.rate) this.srcRate = m.rate;
        this.drain = false;
        if (samples.length > 0) {
          this.idleEmptySamples = 0;
          if (!this.wasActive) {
            this.wasActive = true;
            this.turnStarted = false;
            this.waitFrames = 0;
            this.buffering = true;
            this.port.postMessage({ type: "playing", active: true });
          }
        }
        for (let i = 0; i < samples.length; i++) {
          if (this.avail < this.cap - 1) {
            this.ring[this.writePos] = samples[i];
            this.writePos = (this.writePos + 1) % this.cap;
            this.avail++;
          }
        }
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const prebuffer = Math.round(this.srcRate * (this.turnStarted ? 0.065 : 0.11));
    const waitCapFrames = Math.max(1, Math.round((this.turnStarted ? 0.12 : 0.16) * (sampleRate / out.length)));
    if (this.buffering) {
      if (this.avail > 0) {
        this.waitFrames++;
        this.idleEmptySamples = 0;
      } else {
        this.idleEmptySamples += out.length;
      }
      if (
        this.avail >= prebuffer ||
        (this.drain && this.avail > 0) ||
        (this.waitFrames >= waitCapFrames && this.avail > 0)
      ) {
        this.buffering = false;
        this.turnStarted = true;
        this.waitFrames = 0;
      } else {
        if ((this.drain && this.avail === 0) || (this.wasActive && this.avail === 0 && this.idleEmptySamples >= sampleRate * 0.85)) {
          this.drain = false;
          this.turnStarted = false;
          this.waitFrames = 0;
          this.idleEmptySamples = 0;
          this.gainEnv = 0;
          this.lastOut = 0;
          if (this.wasActive) {
            this.wasActive = false;
            this.port.postMessage({ type: "playing", active: false });
          }
        }
        out.fill(0);
        return true;
      }
    }
    const step = this.srcRate / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (this.avail >= 2) {
        this.idleEmptySamples = 0;
        const idx0 = (this.readPos + Math.floor(this.phase)) % this.cap;
        const idx1 = (idx0 + 1) % this.cap;
        const frac = this.phase - Math.floor(this.phase);
        const s = this.ring[idx0] + frac * (this.ring[idx1] - this.ring[idx0]);
        this.gainEnv = Math.min(1, this.gainEnv + 0.06);
        this.lastOut = s * this.gainEnv;
        out[i] = this.lastOut;
        this.phase += step;
        const adv = Math.floor(this.phase);
        if (adv > 0) {
          const take = Math.min(adv, this.avail - 1);
          this.readPos = (this.readPos + take) % this.cap;
          this.avail -= take;
          this.phase -= take;
        }
      } else if (this.avail === 1) {
        this.idleEmptySamples = 0;
        const s = this.ring[this.readPos];
        this.readPos = (this.readPos + 1) % this.cap;
        this.avail = 0;
        this.phase = 0;
        this.gainEnv = Math.min(1, this.gainEnv + 0.06);
        this.lastOut = s * this.gainEnv;
        out[i] = this.lastOut;
      } else {
        this.idleEmptySamples++;
        this.lastOut *= 0.90;
        out[i] = this.lastOut;
        if (Math.abs(this.lastOut) < 0.0005) {
          this.lastOut = 0;
          this.buffering = true;
          this.waitFrames = 0;
          this.gainEnv = 0;
          if (this.drain || (this.wasActive && this.idleEmptySamples >= sampleRate * 0.85)) {
            this.drain = false;
            this.turnStarted = false;
            this.idleEmptySamples = 0;
            if (this.wasActive) {
              this.wasActive = false;
              this.port.postMessage({ type: "playing", active: false });
            }
          }
          for (let j = i + 1; j < out.length; j++) {
            out[j] = 0;
            this.idleEmptySamples++;
          }
          break;
        }
      }
    }
    return true;
  }
}
registerProcessor("das-pcm-player", DasPcmPlayer);
`;

class AudioEngine {
  public audioCtx: AudioContext | null = null;
  public analyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private playerNode: AudioWorkletNode | null = null;
  private playerBlobUrl: string | null = null;
  private playerInitPromise: Promise<void> | null = null;
  private playerReady: boolean = false;
  private playingUntilPerfMs: number = 0;
  private echoGuardUntilPerfMs: number = 0;
  private ttsSpeakSeq: number = 0;
  private renderTtsVerifiedOk: boolean = false;
  private renderTtsGeoBlockedUntil: number = (() => {
    try {
      if (typeof sessionStorage !== "undefined") {
        const stored = Number(sessionStorage.getItem("das_render_tts_geo_until") || "0");
        return Number.isFinite(stored) ? stored : 0;
      }
    } catch (err) { logDebug("audioIO", err); }
    return 0;
  })();

  private markRenderTtsGeoBlocked(durationMs = 300_000) {
    this.renderTtsGeoBlockedUntil = Date.now() + durationMs;
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem("das_render_tts_geo_until", String(this.renderTtsGeoBlockedUntil));
      }
    } catch (err) { logDebug("audioIO", err); }
  }
  private nextPlayTime: number = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private micStream: MediaStream | null = null;
  public micCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private keepaliveTimer: number | null = null;
  private freqData: Uint8Array = new Uint8Array(512);
  private timeData: Uint8Array = new Uint8Array(1024);
  public micVolume: number = 0;
  public activeMicLabel: string = "";
  public selectedSpeakerId: string = "";
  private userSelectedSpeaker: boolean = false;
  private globalUnlockBound: boolean = false;
  private softGain: number = 1.0;
  private dcPrevX: number = 0;
  private dcPrevY: number = 0;
  private noiseFloor: number = 0.0032;
  private bargeInMs: number = 0;
  private bargePreRoll: string[] = [];
  private bargeEchoLevel: number = 0;
  private bargeCalibMs: number = 0;
  private gateHoldMs: number = 0;
  private inUtterance: boolean = false;
  private tailSilenceSentMs: number = 0;
  private preRollChunks: string[] = [];
  private lastUiStatusAt: number = 0;
  private activeTurnMode: "worklet" | "fallback" | null = null;
  private workletPlaying: boolean = false;
  private speechOnsetFrames: number = 0;
  private typingSuppressUntilMs: number = 0;
  private zeroSignalMs: number = 0;
  private weakSignalMs: number = 0;
  private lastHealthAlertAt: number = 0;
  private hadHealthySignal: boolean = false;
  private deviceChangeBound: boolean = false;
  private rawFallbackAttempted: boolean = false;
  private deviceFallbackAttempted: boolean = false;
  private captureToken: number = 0;
  private playerFailed: boolean = false;
  private pendingWorkletChunks: Array<{ pcm: Float32Array; rate: number }> = [];
  private pendingDrain: boolean = false;
  private lastAppliedSinkId: string | null = null;
  private wholePcmSource: AudioBufferSourceNode | null = null;
  private ttsTimeline: VisemeTimeline | null = null;
  private ttsStartPerfMs: number = 0;
  private ttsDurationMs: number = 0;
  private liveTranscriptText: string = "";
  private liveVisemeTimeline: VisemeTimeline | null = null;
  private liveAudioStartCtxSec: number = 0;
  private liveAudioEndCtxSec: number = 0;
  private liveSpokenChars: number = 0;
  private liveLastFramePerfMs: number = 0;
  private liveTextVersion: number = 0;
  private speakerFreqBuf: Uint8Array = new Uint8Array(256);
  private speakerTimeBuf: Uint8Array = new Uint8Array(512);
  private speakingListeners: Set<(speaking: boolean) => void> = new Set();
  private lastNotifiedSpeaking: boolean = false;
  private speakingEndTimer: number | null = null;
  private underrunResetTimer: number | null = null;
  private pendingUnlockSpeech: { text: string; apiBase?: string } | null = null;
  private prefetchedTtsCache: Map<string, { pcm_base64: string; sample_rate: number }> = new Map();
  private speechFramesInUtterance: number = 0;
  private postSpeechSilenceMs: number = 0;
  private pendingResumeChunks: Array<{ pcm: Float32Array; rate: number }> = [];
  private htmlAudioEl: HTMLAudioElement | null = null;
  private htmlAudioUrl: string | null = null;
  private htmlAudioPlaying: boolean = false;
  private htmlAudioUnlockPrimed: boolean = false;
  private ctxStalledUntilMs: number = 0;
  private ctxStallProbeTimer: number | null = null;
  private liveStreamTurnBackup: Array<{ source: AudioBufferSourceNode; pcm: Float32Array; rate: number }> = [];
  private liveTurnFlushed: boolean = false;
  private liveSupersedeSeq: number = 0;
  private lastPlaybackSuperseded: boolean = false;

  public get wasLastSpeakSuperseded(): boolean {
    return this.lastPlaybackSuperseded;
  }

  private isCtxStalled(): boolean {
    return Date.now() < this.ctxStalledUntilMs;
  }

  constructor() {
    this.bindGlobalUnlock();
  }

  private isMobileAudioDevice(): boolean {
    if (typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || "")) {
      return true;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        return window.matchMedia("(pointer: coarse)").matches;
      } catch {
        return false;
      }
    }
    return false;
  }

  private isAudioCtxSleeping(): boolean {
    if (!this.audioCtx) return true;
    const st = this.audioCtx.state as string;
    return st === "suspended" || st === "interrupted" || st === "closed";
  }

  private ensureHtmlAudioElement(): HTMLAudioElement | null {
    if (typeof Audio === "undefined") return null;
    if (!this.htmlAudioEl) {
      const el = new Audio();
      el.preload = "auto";
      (el as any).playsInline = true;
      (el as any).webkitPlaysInline = true;
      el.volume = 1.0;
      this.htmlAudioEl = el;
    }
    return this.htmlAudioEl;
  }

  private stopHtmlAudioPlayback(notify = true) {
    this.htmlAudioPlaying = false;
    if (this.htmlAudioEl) {
      this.htmlAudioEl.onended = null;
      this.htmlAudioEl.onerror = null;
      try {
        // Only pause without removeAttribute("src")/load() so mobile Chrome/iOS Safari preserve
        // the unlocked media element gesture token across Turn 1 -> Turn 2+ WebSocket replies.
        this.htmlAudioEl.pause();
      } catch (err) { logDebug("audioIO", err); }
    }
    if (this.htmlAudioUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(this.htmlAudioUrl);
      } catch (err) { logDebug("audioIO", err); }
      this.htmlAudioUrl = null;
    }
    if (notify) {
      this.notifySpeakingListeners();
    }
  }

  private applyEdgeRamps(float32Data: Float32Array, sampleRate = 24000) {
    const rate = Math.max(8000, sampleRate);
    const fadeInSamples = Math.min(Math.floor(float32Data.length / 4), Math.round(rate * 0.005));
    const fadeOutSamples = Math.min(Math.floor(float32Data.length / 4), Math.round(rate * 0.015));
    for (let i = 0; i < fadeInSamples; i++) {
      float32Data[i] *= i / Math.max(1, fadeInSamples);
    }
    for (let i = 0; i < fadeOutSamples; i++) {
      float32Data[float32Data.length - 1 - i] *= i / Math.max(1, fadeOutSamples);
    }
  }

  private async playFloatPcmViaHtmlAudio(
    float32Data: Float32Array,
    sampleRate = 24000,
    onEnded?: () => void,
    spokenText?: string,
    onPlaybackStart?: () => void
  ): Promise<boolean> {
    const el = this.ensureHtmlAudioElement();
    if (!el || float32Data.length === 0 || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return false;
    }

    this.clearAudioQueue(false);
    try {
      speaker?.stop?.(false);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (err) { logDebug("audioIO", err); }

    const rate = Math.max(8000, sampleRate);
    const ramped = new Float32Array(float32Data);
    this.applyEdgeRamps(ramped, rate);
    const wavBlob = encodeFloatPcm16ToWavBlob(ramped, rate);
    const wavUrl = URL.createObjectURL(wavBlob);

    this.htmlAudioUrl = wavUrl;
    el.src = wavUrl;
    el.volume = 1.0;

    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    const durationMs = Math.max(120, (ramped.length / rate) * 1000);
    const speechSpan = this.detectSpeechSpanMs(ramped, rate);
    this.ttsTimeline = spokenText ? buildVisemeTimeline(spokenText) : null;
    this.ttsStartPerfMs = nowPerf + speechSpan.startMs;
    this.ttsDurationMs = Math.max(120, speechSpan.durationMs || durationMs);
    this.playingUntilPerfMs = nowPerf + durationMs;
    this.htmlAudioPlaying = true;
    this.htmlAudioUnlockPrimed = true;

    const finishHtmlPlayback = () => {
      if (this.htmlAudioUrl === wavUrl) {
        const endNow = typeof performance !== "undefined" ? performance.now() : Date.now();
        this.ttsTimeline = null;
        this.ttsDurationMs = 0;
        this.playingUntilPerfMs = 0;
        this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, endNow + 260);
        this.stopHtmlAudioPlayback(true);
        onEnded?.();
      }
    };
    el.onended = finishHtmlPlayback;
    el.onerror = finishHtmlPlayback;

    try {
      await el.play();
      if (this.htmlAudioUrl !== wavUrl) {
        return false;
      }
      const startedPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
      this.ttsStartPerfMs = startedPerf + speechSpan.startMs;
      this.playingUntilPerfMs = startedPerf + durationMs;
      // Arm echo guard ONLY after play() actually resolves; a rejected play() must never dead-mute the mic!
      this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, this.playingUntilPerfMs + 260);
      this.notifySpeakingListeners();
      onPlaybackStart?.();
      return true;
    } catch {
      if (this.htmlAudioUrl !== wavUrl) {
        return false;
      }
      this.ttsTimeline = null;
      this.ttsDurationMs = 0;
      this.playingUntilPerfMs = 0;
      this.echoGuardUntilPerfMs = 0;
      this.stopHtmlAudioPlayback(true);
      if (spokenText) {
        this.pendingUnlockSpeech = { text: spokenText };
      }
      return false;
    }
  }

  private bindGlobalUnlock() {
    if (
      this.globalUnlockBound ||
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    this.globalUnlockBound = true;
    const resumeExisting = () => {
      if (!this.audioCtx || this.audioCtx.state !== "running") {
        this.unlockAudio();
      } else {
        this.flushPendingResumeChunks();
      }
      if (this.micCtx && (this.micCtx.state === "suspended" || (this.micCtx.state as string) === "interrupted")) {
        this.micCtx.resume().catch((err) => { logDebug("audioIO", err); });
      }
      const queuedSpeech = this.pendingUnlockSpeech;
      if (queuedSpeech) {
        this.pendingUnlockSpeech = null;
        void this.speakTextPuckOrLocal(queuedSpeech.text, queuedSpeech.apiBase);
      }
    };
    window.addEventListener("pointerdown", resumeExisting, { passive: true });
    window.addEventListener("touchstart", resumeExisting, { passive: true });
    window.addEventListener("keydown", resumeExisting, { passive: true });
  }

  public onSpeakingStateChange(cb: (speaking: boolean) => void): () => void {
    this.speakingListeners.add(cb);
    try {
      cb(this.isSpeaking());
    } catch (err) { logDebug("audioIO", err); }
    return () => {
      this.speakingListeners.delete(cb);
    };
  }

  private notifySpeakingListeners() {
    const speaking = this.isSpeaking();
    if (speaking) {
      const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
      const waitMs = Math.max(80, Math.min(16000, this.playingUntilPerfMs + 110 - nowPerf));
      if (this.speakingEndTimer !== null) {
        globalThis.clearTimeout(this.speakingEndTimer);
      }
      this.speakingEndTimer = globalThis.setTimeout(() => {
        this.speakingEndTimer = null;
        this.notifySpeakingListeners();
      }, waitMs) as unknown as number;
    } else if (this.speakingEndTimer !== null) {
      globalThis.clearTimeout(this.speakingEndTimer);
      this.speakingEndTimer = null;
    }
    if (speaking === this.lastNotifiedSpeaking) return;
    this.lastNotifiedSpeaking = speaking;
    this.speakingListeners.forEach((cb) => {
      try {
        cb(speaking);
      } catch (err) { logDebug("audioIO", err); }
    });
  }

  public notifyTypingActivity(durationMs = 850) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.typingSuppressUntilMs = Math.max(this.typingSuppressUntilMs, now + durationMs);
    this.speechOnsetFrames = 0;
    if (!this.inUtterance) {
      this.gateHoldMs = 0;
      this.preRollChunks = [];
    }
  }

  private ensurePlayerWorklet() {
    if (!this.audioCtx || !this.analyser || this.playerReady || this.playerInitPromise || this.playerFailed) return;
    if (!this.audioCtx.audioWorklet || typeof Blob === "undefined") {
      this.playerFailed = true;
      return;
    }

    const ctx = this.audioCtx;
    const analyser = this.analyser;
    this.playerInitPromise = (async () => {
      try {
        try {
          await ctx.audioWorklet.addModule("/worklets/das-pcm-player.js");
        } catch {
          const blob = new Blob([PCM_PLAYER_WORKLET_CODE], { type: "application/javascript" });
          this.playerBlobUrl = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(this.playerBlobUrl);
        }
        if (this.audioCtx !== ctx || this.analyser !== analyser) return;
        const node = new AudioWorkletNode(ctx, "das-pcm-player", {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        node.port.onmessage = (evt) => {
          if (evt.data?.type === "playing") {
            const active = Boolean(evt.data.active);
            this.workletPlaying = active;
            if (!active) {
              const nowP = typeof performance !== "undefined" ? performance.now() : Date.now();
              this.playingUntilPerfMs = nowP + 110;
              this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, nowP + 260);
            }
            this.notifySpeakingListeners();
          }
        };
        node.connect(analyser);
        this.playerNode = node;
        this.playerReady = true;
        this.activeTurnMode = "worklet";
        // Flush any initial burst chunks that arrived while addModule() compiled
        while (this.pendingWorkletChunks.length > 0) {
          const item = this.pendingWorkletChunks.shift();
          if (!item) continue;
          node.port.postMessage(
            { type: "push", pcm: item.pcm.buffer, rate: item.rate },
            [item.pcm.buffer]
          );
        }
        if (this.pendingDrain) {
          this.pendingDrain = false;
          node.port.postMessage({ type: "drain" });
        }
      } catch (err) {
        this.playerFailed = true;
        console.warn("AudioWorklet PCM player fallback active:", err);
        const queued = this.pendingWorkletChunks.splice(0);
        for (const item of queued) {
          this.scheduleFallbackFloatPcm(item.pcm, item.rate);
        }
        this.pendingDrain = false;
      }
    })();
  }

  public initContext() {
    if (this.audioCtx && this.audioCtx.state === "closed") {
      this.audioCtx = null;
      this.analyser = null;
      this.masterGain = null;
      this.playerNode = null;
      this.playerInitPromise = null;
      this.playerReady = false;
      this.playerFailed = false;
      this.pendingWorkletChunks = [];
      this.pendingDrain = false;
      this.activeSources = [];
      this.activeTurnMode = null;
      this.nextPlayTime = 0;
      this.playingUntilPerfMs = 0;
    }
    if (!this.audioCtx) {
      const AudioContextClass =
        (typeof window !== "undefined"
          ? window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
          : undefined) ||
        (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext ||
        (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      try {
        // Use native hardware sample rate on BOTH desktop/laptop and mobile/tablet so playback
        // never fights duplex 48kHz mic clocks on Windows WASAPI, macOS CoreAudio, or Bluetooth HFP.
        this.audioCtx = new AudioContextClass({ latencyHint: "interactive" });
      } catch {
        try {
          this.audioCtx = new AudioContextClass({ latencyHint: "interactive" });
        } catch {
          this.audioCtx = new AudioContextClass();
        }
      }
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.18;
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = 1.0;
      this.analyser.connect(this.masterGain);
      this.masterGain.connect(this.audioCtx.destination);
      if (this.selectedSpeakerId && typeof (this.audioCtx as any).setSinkId === "function") {
        (this.audioCtx as any).setSinkId(this.selectedSpeakerId).catch((err: unknown) => { logDebug("audioIO", err); });
      }
      this.audioCtx.onstatechange = () => {
        if (!this.audioCtx) return;
        if (this.audioCtx.state === "running") {
          this.flushPendingResumeChunks();
          const queuedSpeech = this.pendingUnlockSpeech;
          if (queuedSpeech) {
            this.pendingUnlockSpeech = null;
            void this.speakTextPuckOrLocal(queuedSpeech.text, queuedSpeech.apiBase);
          }
        } else if (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted") {
          this.audioCtx.resume().catch((err) => { logDebug("audioIO", err); });
        }
      };
      this.bindAutoDeviceChange();
    }
    if (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted") {
      this.audioCtx.resume().then(() => {
        this.flushPendingResumeChunks();
      }).catch((err) => { logDebug("audioIO", err); });
    }
  }

  private bindAutoDeviceChange() {
    if (this.deviceChangeBound || typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) {
      return;
    }
    this.deviceChangeBound = true;
    navigator.mediaDevices.addEventListener("devicechange", () => {
      void this.autoSyncOutputDevice();
    });
  }

  public async autoSyncOutputDevice() {
    try {
      // Keep Chrome's default sink ("") unless user explicitly picked a speaker so Windows BT/headset switches stay native
      if (!this.userSelectedSpeaker || !this.selectedSpeakerId) {
        if (this.audioCtx && this.lastAppliedSinkId && this.lastAppliedSinkId !== "") {
          await this.setOutputDevice("", false);
        }
        return;
      }
      const devices = await this.listAudioDevices();
      const stillPresent = devices.outputs.some((d) => d.deviceId === this.selectedSpeakerId);
      if (!stillPresent) {
        await this.setOutputDevice("", false);
      } else if (this.selectedSpeakerId !== (this.lastAppliedSinkId ?? "")) {
        await this.setOutputDevice(this.selectedSpeakerId, true);
      }
    } catch (err) { logDebug("audioIO", err); }
  }

  public unlockAudio() {
    this.ctxStalledUntilMs = 0;
    try {
      if (
        !this.htmlAudioPlaying &&
        !this.htmlAudioUnlockPrimed &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        const el = this.ensureHtmlAudioElement();
        if (el) {
          this.htmlAudioUnlockPrimed = true;
          const silentUrl = URL.createObjectURL(encodeFloatPcm16ToWavBlob(new Float32Array(16), 8000));
          el.src = silentUrl;
          void el.play().then(() => {
            if (!this.htmlAudioPlaying) {
              el.pause();
              try {
                URL.revokeObjectURL(silentUrl);
              } catch (err) { logDebug("audioIO", err); }
            }
          }).catch(() => {
            this.htmlAudioUnlockPrimed = false;
            try {
              URL.revokeObjectURL(silentUrl);
            } catch (err) { logDebug("audioIO", err); }
          });
        }
      }
      this.initContext();
      if (!this.audioCtx || !this.masterGain) return;
      if (this.audioCtx.state === "running") {
        this.flushPendingResumeChunks();
        return;
      }
      if (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted") {
        this.audioCtx.resume().then(() => {
          this.flushPendingResumeChunks();
        }).catch((err) => { logDebug("audioIO", err); });
      }
      const silentBuf = this.audioCtx.createBuffer(1, 1, this.audioCtx.sampleRate || 24000);
      const src = this.audioCtx.createBufferSource();
      src.buffer = silentBuf;
      src.connect(this.masterGain);
      src.start(0);
    } catch (err) { logDebug("audioIO", err); }
  }

  public async setOutputDevice(deviceId: string, isUserChoice = true) {
    const normalized = deviceId || "";
    this.selectedSpeakerId = normalized;
    this.userSelectedSpeaker = Boolean(isUserChoice && normalized);
    if (!this.audioCtx && !normalized) {
      this.lastAppliedSinkId = "";
      return;
    }
    this.initContext();
    if (this.lastAppliedSinkId === normalized) return;
    if (this.audioCtx && typeof (this.audioCtx as any).setSinkId === "function") {
      try {
        await (this.audioCtx as any).setSinkId(normalized);
        this.lastAppliedSinkId = normalized;
      } catch (err) {
        console.warn("setSinkId failed:", err);
      }
    } else {
      this.lastAppliedSinkId = normalized;
    }
  }

  public async listAudioDevices(): Promise<{
    inputs: MediaDeviceOption[];
    outputs: MediaDeviceOption[];
  }> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
      return { inputs: [], outputs: [] };
    }
    const all = await navigator.mediaDevices.enumerateDevices();
    const inputs = all
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
        kind: d.kind,
      }));
    const outputs = all
      .filter((d) => d.kind === "audiooutput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Speaker / Headphones ${idx + 1}`,
        kind: d.kind,
      }));
    return { inputs, outputs };
  }

  // Calculate volume using instantaneous RMS + vocal spectrum via AnalyserNode
  public getVolume(): number {
    return this.getSpeechFormants().volume;
  }

  public updateLiveTranscript(fullText: string) {
    const clean = (fullText || "").trim();
    if (!clean) {
      this.liveTranscriptText = "";
      this.liveVisemeTimeline = null;
      this.liveSpokenChars = 0;
      this.liveLastFramePerfMs = 0;
      this.liveTextVersion++;
      return;
    }
    if (clean !== this.liveTranscriptText) {
      this.liveTranscriptText = clean;
      this.liveVisemeTimeline = buildVisemeTimeline(clean);
      this.liveTextVersion++;
      if (this.liveSpokenChars >= clean.length) {
        this.liveSpokenChars = Math.max(0, clean.length - 1);
      }
    }
  }

  private detectSpeechSpanMs(samples: Float32Array, sampleRate: number): { startMs: number; durationMs: number } {
    const totalMs = (samples.length / Math.max(8000, sampleRate)) * 1000;
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < samples.length; i++) {
      if (Math.abs(samples[i]) > 0.014) {
        firstIdx = i;
        break;
      }
    }
    for (let i = samples.length - 1; i >= 0; i--) {
      if (Math.abs(samples[i]) > 0.014) {
        lastIdx = i;
        break;
      }
    }
    if (firstIdx < 0 || lastIdx <= firstIdx) {
      return { startMs: 0, durationMs: Math.max(120, totalMs) };
    }
    const startMs = (firstIdx / Math.max(8000, sampleRate)) * 1000;
    const durationMs = Math.max(120, ((lastIdx - firstIdx) / Math.max(8000, sampleRate)) * 1000);
    return { startMs, durationMs };
  }

  /**
   * Returns instantaneous syllable amplitude, zero-crossing rate (ZCR), vocal formant bands (including F2 low/high),
   * and audio-locked phonetic viseme weights for both whole-clip TTS and live streaming PCM turns.
   */
  public getSpeechFormants(): {
    volume: number;
    low: number;
    mid: number;
    high: number;
    zcr: number;
    f2Low: number;
    f2High: number;
    isSpeaking: boolean;
    viseme?: VisemeWeights | null;
  } {
    const speakerFallback = () => {
      const sv = speaker.getSpeechViseme();
      if (sv) {
        const lowVal = sv.weights.pucker + sv.weights.jawOpen * 0.6;
        const midVal = sv.weights.stretch + sv.weights.upperUp * 0.5;
        return {
          volume: sv.volume,
          low: lowVal,
          mid: midVal,
          high: sv.weights.funnel * 0.5 + (sv.weights.stretch > 0.3 ? 0.2 : 0),
          zcr: 0.08,
          f2Low: sv.weights.pucker * 0.8 + sv.weights.funnel * 0.4,
          f2High: sv.weights.stretch * 0.8 + sv.weights.smile * 0.3,
          isSpeaking: true,
          viseme: sv.weights,
        };
      }
      const spkAnalyser = speaker.getAnalyser();
      if (spkAnalyser && speaker.isSpeaking) {
        const fftSize = spkAnalyser.fftSize;
        if (this.speakerTimeBuf.length !== fftSize) {
          this.speakerTimeBuf = new Uint8Array(fftSize);
        }
        if (this.speakerFreqBuf.length !== spkAnalyser.frequencyBinCount) {
          this.speakerFreqBuf = new Uint8Array(spkAnalyser.frequencyBinCount);
        }
        spkAnalyser.getByteTimeDomainData(this.speakerTimeBuf as any);
        spkAnalyser.getByteFrequencyData(this.speakerFreqBuf as any);
        const ac = analyzeAcousticFrame(
          this.speakerTimeBuf,
          this.speakerFreqBuf,
          spkAnalyser.context.sampleRate || 24000,
          fftSize
        );
        if (ac.rms >= 0.0075) {
          const vol = Math.min(1.0, Math.pow(Math.max(0.0, (ac.rms - 0.006) * 5.8), 0.72));
          return { volume: vol, low: ac.low, mid: ac.mid, high: ac.high, zcr: ac.zcr, f2Low: ac.f2Low, f2High: ac.f2High, isSpeaking: true, viseme: null };
        }
        return { volume: 0, low: 0, mid: 0, high: 0, zcr: 0, f2Low: 0, f2High: 0, isSpeaking: true, viseme: null };
      }
      const spk = speaker.level();
      if (spk <= 0.01) {
        return { volume: 0, low: 0, mid: 0, high: 0, zcr: 0, f2Low: 0, f2High: 0, isSpeaking: false, viseme: null };
      }
      return {
        volume: Math.min(1, spk * 1.4),
        low: spk,
        mid: spk * 0.75,
        high: spk * 0.35,
        zcr: 0.08,
        f2Low: spk * 0.5,
        f2High: spk * 0.5,
        isSpeaking: true,
        viseme: null,
      };
    };

    const activePlayback = this.isSpeaking();
    if (this.htmlAudioPlaying) {
      const nowPerfHtml = typeof performance !== "undefined" ? performance.now() : Date.now();
      let visemeHtml: VisemeWeights | null = null;
      if (this.ttsTimeline && this.ttsDurationMs > 0 && nowPerfHtml >= this.ttsStartPerfMs) {
        const frac = Math.max(0, Math.min(1, (nowPerfHtml - this.ttsStartPerfMs) / this.ttsDurationMs));
        visemeHtml = this.ttsTimeline.sampleAtFraction(frac);
      }
      const openVol = visemeHtml
        ? Math.min(1, Math.max(0.18, visemeHtml.jawOpen * 1.4 + visemeHtml.upperUp * 0.6))
        : 0.42;
      return {
        volume: openVol,
        low: openVol * 0.75,
        mid: openVol * 0.6,
        high: openVol * 0.3,
        zcr: 0.08,
        f2Low: openVol * 0.5,
        f2High: openVol * 0.5,
        isSpeaking: true,
        viseme: visemeHtml,
      };
    }
    if (!this.analyser || !this.audioCtx || !activePlayback) {
      this.liveLastFramePerfMs = 0;
      return speakerFallback();
    }

    const fftSize = this.analyser.fftSize;
    if (this.timeData.length !== fftSize) {
      this.timeData = new Uint8Array(fftSize);
    }
    if (this.freqData.length !== this.analyser.frequencyBinCount) {
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    }

    this.analyser.getByteTimeDomainData(this.timeData as any);
    this.analyser.getByteFrequencyData(this.freqData as any);
    const { rms, zcr, low, mid, high, f2Low, f2High } = analyzeAcousticFrame(
      this.timeData,
      this.freqData,
      this.audioCtx.sampleRate || 48000,
      fftSize
    );
    const speakingNow = activePlayback || rms > 0.0065;
    if (!speakingNow) {
      this.liveLastFramePerfMs = 0;
      return speakerFallback();
    }

    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dtSec =
      this.liveLastFramePerfMs > 0
        ? Math.min(0.08, Math.max(0, (nowPerf - this.liveLastFramePerfMs) / 1000))
        : 0.016;
    this.liveLastFramePerfMs = nowPerf;

    // Genuine pause / silence inside an active turn -> close lips cleanly instead of holding an open mouth
    if (rms < 0.0045) {
      if (activePlayback) {
        return { volume: 0, low: 0, mid: 0, high: 0, zcr: 0, f2Low: 0, f2High: 0, isSpeaking: true, viseme: null };
      }
      return speakerFallback();
    }

    const volume = Math.min(1.0, Math.pow(Math.max(0.0, (rms - 0.004) * 6.0), 0.72));
    let viseme: VisemeWeights | null = null;
    if (this.wholePcmSource && this.ttsTimeline && this.ttsDurationMs > 0) {
      const hasSpokenVisemes = this.ttsTimeline.segments.some((s) => s.viseme !== "SIL");
      if (hasSpokenVisemes) {
        if (nowPerf < this.ttsStartPerfMs) {
          viseme = { ...VISEME_PRESETS.SIL };
        } else {
          const frac = Math.max(0, Math.min(1, (nowPerf - this.ttsStartPerfMs) / this.ttsDurationMs));
          viseme = this.ttsTimeline.sampleAtFraction(frac);
        }
      }
    } else if (
      this.liveVisemeTimeline &&
      this.liveTranscriptText.length > 0 &&
      this.liveVisemeTimeline.segments.some((s) => s.viseme !== "SIL")
    ) {
      // Monotonic audio-gated char cursor so streaming transcript updates never jump lips backwards
      if (rms >= 0.0045) {
        const charsPerSec = 13.5 + volume * 4.5;
        this.liveSpokenChars = Math.min(
          Math.max(0, this.liveTranscriptText.length - 1),
          this.liveSpokenChars + dtSec * charsPerSec
        );
      }
      const charIdx = Math.floor(this.liveSpokenChars);
      const subProg = this.liveSpokenChars - charIdx;
      viseme = this.liveVisemeTimeline.sampleAtCharIndex(charIdx, subProg);
    }

    return { volume, low, mid, high, zcr, f2Low, f2High, isSpeaking: true, viseme };
  }

  private decodeBase64Pcm16(base64Pcm: string): Float32Array | null {
    let binaryStr: string;
    try {
      const atobFn =
        typeof window !== "undefined" && typeof window.atob === "function"
          ? window.atob.bind(window)
          : globalThis.atob;
      binaryStr = atobFn(base64Pcm);
    } catch {
      return null;
    }

    let len = binaryStr.length;
    if (len <= 0) return null;

    let bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    // Defensive RIFF/WAVE strip (discards any trailing C2PA/metadata chunk so it can never buzz)
    if (
      bytes.length > 44 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
    ) {
      let pos = 12;
      let sliced: typeof bytes | null = null;
      while (pos + 8 <= bytes.length) {
        const cId =
          String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
        const cSize =
          (bytes[pos + 4]) |
          (bytes[pos + 5] << 8) |
          (bytes[pos + 6] << 16) |
          ((bytes[pos + 7] << 24) >>> 0);
        const bodyStart = pos + 8;
        const bodyEnd = Math.min(bytes.length, bodyStart + (cSize >>> 0));
        if (cId === "data") {
          sliced = bytes.subarray(bodyStart, bodyEnd);
          break;
        }
        pos = bodyStart + (cSize >>> 0) + (cSize % 2);
      }
      bytes = sliced || bytes.subarray(44);
    }

    const safeLen = bytes.length - (bytes.length % 2);
    if (safeLen <= 0) return null;
    // Align to 2-byte boundary before Int16Array view (defends against odd RIFF chunk offsets)
    if (bytes.byteOffset % 2 !== 0) {
      bytes = bytes.slice(0, safeLen);
    }

    const int16Data = new Int16Array(bytes.buffer, bytes.byteOffset, safeLen / 2);
    const float32Data = new Float32Array(int16Data.length);
    for (let i = 0; i < int16Data.length; i++) {
      float32Data[i] = int16Data[i] / 32768.0;
    }
    return float32Data;
  }

  private normalizePuckTtsText(rawText: string): string {
    const cleaned = (rawText || "")
      .split("|||")[0]
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/```[\s\S]*?```/g, " code snippet shown on screen. ")
      .replace(/O\(\s*n(?:\s*\*\s*|\s+)log\s*n\s*\)/gi, "Big O of n log n")
      .replace(/O\(\s*log\s*n\s*\)/gi, "Big O of log n")
      .replace(/O\(\s*n\s*(?:²|\^2)\s*\)/gi, "Big O of n squared")
      .replace(/O\(\s*n\s*\*\s*k\s*\)/gi, "Big O of n times k")
      .replace(/O\(\s*m\s*\+\s*n\s*\)/gi, "Big O of m plus n")
      .replace(/O\(\s*n\s*\)/gi, "Big O of n")
      .replace(/O\(\s*1\s*\)/gi, "Big O of 1")
      .replace(/O\(\s*k\s*\)/gi, "Big O of k")
      .replace(/\[([^[\]]{1,40})\]/g, "$1")
      .replace(/[*_#`>|~]/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\b(\w+(?:\s+\w+){0,3})(?:\s+\1\b)+/gi, "$1")
      .trim();
    if (cleaned.length <= 1100) return cleaned;
    const cutoff = cleaned.lastIndexOf(".", 1100);
    return cutoff >= 320 ? cleaned.slice(0, cutoff + 1).trim() : cleaned.slice(0, 1100).trim();
  }

  public hasCachedPuckTts(rawText: string): boolean {
    const cleaned = this.normalizePuckTtsText(rawText);
    return Boolean(cleaned && this.prefetchedTtsCache.has(cleaned));
  }

  public async prefetchPuckTts(texts: string[], apiBase?: string): Promise<void> {
    if (typeof window === "undefined") return;
    const isLocalDev =
      Boolean((import.meta as any).env?.DEV) &&
      (window.location?.hostname === "localhost" || window.location?.hostname === "127.0.0.1");
    const effectiveApiBase =
      apiBase !== undefined
        ? apiBase
        : (import.meta as any).env?.VITE_API_BASE_URL ||
        (import.meta as any).env?.VITE_BACKEND_URL ||
        (isLocalDev ? "" : "https://pathfinder-backend-sg.onrender.com");

    const canUseSameOriginEdge =
      !isLocalDev &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      );
    // Render is not geo-blocked merely because it is the configured backend.
    // Skip it only after an actual geo_blocked response established a cooldown.
    let prefetchUrl =
      canUseSameOriginEdge && Date.now() < this.renderTtsGeoBlockedUntil
        ? "/api/edge-tts"
        : `${effectiveApiBase}/api/voice/tts`;

    for (const raw of texts) {
      const cleaned = this.normalizePuckTtsText(raw);
      if (!cleaned || this.prefetchedTtsCache.has(cleaned)) continue;
      if (prefetchUrl.includes("/api/voice/tts") && Date.now() < this.renderTtsGeoBlockedUntil) {
        if (!canUseSameOriginEdge) break;
        prefetchUrl = "/api/edge-tts";
      }
      try {
        const ac = new AbortController();
        const tid =
          prefetchUrl.includes("/api/voice/tts") && canUseSameOriginEdge && !this.renderTtsVerifiedOk
            ? window.setTimeout(() => ac.abort(), 2800)
            : null;
        let resp: Response;
        try {
          resp = await apiFetch(prefetchUrl, {
            method: "POST",
            headers: getPuckTtsHeaders(prefetchUrl),
            signal: ac.signal,
            body: JSON.stringify({ text: cleaned, voice: "Puck" }),
          });
        } finally {
          if (tid !== null) window.clearTimeout(tid);
        }
        if (!resp.ok) {
          if (prefetchUrl.includes("/api/voice/tts") && canUseSameOriginEdge) {
            this.markRenderTtsGeoBlocked(180_000);
            prefetchUrl = "/api/edge-tts";
            const edgeResp = await apiFetch(prefetchUrl, {
              method: "POST",
              headers: getPuckTtsHeaders(prefetchUrl),
              body: JSON.stringify({ text: cleaned, voice: "Puck" }),
            });
            if (!edgeResp.ok) break;
            const edgeData = await edgeResp.json();
            if (edgeData?.status === "ok" && edgeData?.pcm_base64) {
              this.prefetchedTtsCache.set(cleaned, {
                pcm_base64: edgeData.pcm_base64,
                sample_rate: Number(edgeData.sample_rate) || 24000,
              });
              continue;
            }
          }
          break;
        }
        const data = await resp.json();
        if (data?.geo_blocked) {
          this.markRenderTtsGeoBlocked(1_800_000);
          if (!canUseSameOriginEdge) break;
          prefetchUrl = "/api/edge-tts";
          const edgeResp = await apiFetch(prefetchUrl, {
            method: "POST",
            headers: getPuckTtsHeaders(prefetchUrl),
            body: JSON.stringify({ text: cleaned, voice: "Puck" }),
          });
          if (!edgeResp.ok) break;
          const edgeData = await edgeResp.json();
          if (edgeData?.status === "ok" && edgeData?.pcm_base64) {
            this.prefetchedTtsCache.set(cleaned, {
              pcm_base64: edgeData.pcm_base64,
              sample_rate: Number(edgeData.sample_rate) || 24000,
            });
            continue;
          }
          break;
        }
        if (prefetchUrl.includes("/api/voice/tts") && data?.status === "ok") {
          this.renderTtsVerifiedOk = true;
        }
        if (data?.status === "ok" && data?.pcm_base64) {
          this.prefetchedTtsCache.set(cleaned, {
            pcm_base64: data.pcm_base64,
            sample_rate: Number(data.sample_rate) || 24000,
          });
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  // Speak text aloud strictly via genuine Gemini 4 / 3.8 Live Puck voice:
  // 1) cached Live Puck PCM -> 2) backend /api/voice/tts (gemini-4-live / 3.8-live Puck) -> 3) Live WS speakVerbatim -> 4) emergency /api/edge-tts fallback
  public async speakTextPuckOrLocal(
    rawText: string,
    apiBase?: string,
    options?: {
      signal?: AbortSignal;
      shouldContinue?: () => boolean;
      onPlaybackStart?: () => void;
      forcePuckTts?: boolean;
    }
  ): Promise<boolean> {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (err) { logDebug("audioIO", err); }
    }
    const cleaned = this.normalizePuckTtsText(rawText);
    if (!cleaned) return false;
    if (options?.signal?.aborted || (options?.shouldContinue && !options.shouldContinue())) {
      return false;
    }

    const isLocalDev =
      typeof window !== "undefined" &&
      Boolean((import.meta as any).env?.DEV) &&
      (window.location?.hostname === "localhost" || window.location?.hostname === "127.0.0.1");
    const effectiveApiBase =
      apiBase !== undefined
        ? apiBase
        : (import.meta as any).env?.VITE_API_BASE_URL ||
        (import.meta as any).env?.VITE_BACKEND_URL ||
        (isLocalDev ? "" : "https://pathfinder-backend-sg.onrender.com");

    const speakSeq = ++this.ttsSpeakSeq;
    const startLiveSupersedeSeq = this.liveSupersedeSeq;
    this.lastPlaybackSuperseded = false;
    this.pendingUnlockSpeech = null;
    this.unlockAudio();

    const isTurnSuperseded = () =>
      speakSeq !== this.ttsSpeakSeq ||
      startLiveSupersedeSeq !== this.liveSupersedeSeq ||
      Boolean(options?.signal?.aborted) ||
      Boolean(options?.shouldContinue && !options.shouldContinue());

    const cachedAudio = this.prefetchedTtsCache.get(cleaned);
    if (cachedAudio) {
      const playedCached = await this.playWholePcmBase64(
        cachedAudio.pcm_base64,
        cachedAudio.sample_rate,
        undefined,
        cleaned,
        options?.onPlaybackStart
      );
      if (playedCached) return true;
      if (isTurnSuperseded()) return false;
    }

    const canUseSameOriginEdge =
      typeof window !== "undefined" &&
      !isLocalDev &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      );

    const tryTtsEndpoint = async (url: string, timeoutMs: number): Promise<boolean> => {
      const localAc = new AbortController();
      const onOuterAbort = () => localAc.abort();
      options?.signal?.addEventListener("abort", onOuterAbort, { once: true });
      const timerId = window.setTimeout(() => localAc.abort(), timeoutMs);
      const routeStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      const routeName = url.includes("/api/voice/tts") ? "render-puck-tts" : "vercel-puck-tts";
      try {
        const resp = await apiFetch(url, {
          method: "POST",
          headers: getPuckTtsHeaders(url),
          signal: localAc.signal,
          body: JSON.stringify({ text: cleaned, voice: "Puck" }),
        });
        if (isTurnSuperseded()) {
          return false;
        }
        if (!resp.ok) {
          console.warn("[DAS Puck TTS] endpoint rejected request", {
            route: routeName,
            status: resp.status,
            durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - routeStartedAt),
          });
        }
        if (resp.ok) {
          const data = await resp.json();
          if (isTurnSuperseded()) {
            return false;
          }
          if (data?.geo_blocked && url.includes("/api/voice/tts")) {
            this.markRenderTtsGeoBlocked(300_000);
          }
          if (data?.status === "ok" && data?.pcm_base64) {
            if (url.includes("/api/voice/tts")) {
              this.renderTtsVerifiedOk = true;
            }
            const sr = Number(data.sample_rate) || 24000;
            this.prefetchedTtsCache.set(cleaned, { pcm_base64: data.pcm_base64, sample_rate: sr });
            if (this.prefetchedTtsCache.size > 24) {
              const oldest = this.prefetchedTtsCache.keys().next().value;
              if (oldest !== undefined) this.prefetchedTtsCache.delete(oldest);
            }
            const played = await this.playWholePcmBase64(
              data.pcm_base64,
              sr,
              undefined,
              cleaned,
              options?.onPlaybackStart
            );
            if (played) {
              logDebug("DAS Puck TTS:playback-started", {
                route: routeName,
                durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - routeStartedAt),
                sampleRate: sr,
                audioBytes: Math.floor(data.pcm_base64.length * 0.75),
              });
              return true;
            }
            if (isTurnSuperseded()) {
              return false;
            }
          } else if (data?.status) {
            console.warn("[DAS Puck TTS] endpoint returned no playable audio", {
              route: routeName,
              status: String(data.status),
              durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - routeStartedAt),
            });
          }
        }
      } catch (err: any) {
        if (options?.signal?.aborted) return false;
        console.warn("[DAS Puck TTS] endpoint request failed", {
          route: routeName,
          durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - routeStartedAt),
          reason: err?.name === "AbortError" ? "timeout" : String(err?.message || "network_error").slice(0, 120),
        });
      } finally {
        window.clearTimeout(timerId);
        options?.signal?.removeEventListener("abort", onOuterAbort);
      }
      return false;
    };

    // Tier 0: Direct Ephemeral-Token gemini-4-live / 3.8-live WebSocket (100% EXACT native 24kHz calm Puck voice,
    // ~0.4s latency, zero unary voice timbre drift, zero 10/day unary TTS quota burn)
    const directLiveSock = typeof window !== "undefined" ? (window as any).dasSocket : null;
    if (
      !options?.forcePuckTts &&
      directLiveSock?.isDirectLiveConnected &&
      typeof directLiveSock.speakVerbatim === "function"
    ) {
      if (this.audioCtx && (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted")) {
        await Promise.race([
          this.audioCtx.resume().catch((err) => { logDebug("audioIO", err); }),
          new Promise<void>((r) => setTimeout(r, 300)),
        ]);
      }
      if (isTurnSuperseded()) {
        return false;
      }
      const liveStarted = await new Promise<boolean>((resolve) => {
        let done = false;
        let verbatimToken: number | undefined;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          window.clearTimeout(watchdog);
          options?.signal?.removeEventListener("abort", onAbort);
          resolve(ok);
        };
        const onAbort = () => {
          directLiveSock.cancelPendingVerbatim?.(verbatimToken);
          finish(false);
        };
        options?.signal?.addEventListener("abort", onAbort, { once: true });
        const watchdog = window.setTimeout(() => {
          directLiveSock.cancelPendingVerbatim?.(verbatimToken);
          finish(false);
        }, Math.max(4500, Math.min(9000, Math.round(cleaned.length * 4 + 3500))));
        verbatimToken = directLiveSock.speakVerbatim(
          cleaned,
          "coach_read",
          () => {
            if (
              speakSeq !== this.ttsSpeakSeq ||
              options?.signal?.aborted ||
              (options?.shouldContinue && !options.shouldContinue())
            ) {
              directLiveSock.cancelPendingVerbatim?.(verbatimToken);
              finish(false);
              return;
            }
            options?.onPlaybackStart?.();
            finish(true);
          },
          () => finish(false),
          true
        );
      });
      if (liveStarted) return true;
      if (isTurnSuperseded()) {
        return false;
      }
    }

    // Tier 1: Hit backend /api/voice/tts FIRST when not on geo-blocked Render SG
    const liveTtsTimeoutMs =
      canUseSameOriginEdge && !this.renderTtsVerifiedOk
        ? 2800
        : Math.max(9500, Math.min(20000, Math.round(cleaned.length * 16 + 5000)));
    // Only skip Render while it is inside a geo-block cooldown learned from an actual
    // geo_blocked response. Merely using Render as API_BASE is not evidence of a geo-block.
    const skipGeoBlockedRender =
      canUseSameOriginEdge && Date.now() < this.renderTtsGeoBlockedUntil;

    if (!skipGeoBlockedRender) {
      if (await tryTtsEndpoint(`${effectiveApiBase}/api/voice/tts`, liveTtsTimeoutMs)) {
        return true;
      }
      if (isTurnSuperseded()) {
        return false;
      }
      if (canUseSameOriginEdge && !this.renderTtsVerifiedOk) {
        // Bound sleeping/unreachable Render wait so Turn 1 hits same-origin Edge Live Puck fast
        this.markRenderTtsGeoBlocked(180_000);
      }
    }

    if (isTurnSuperseded()) {
      return false;
    }

    // Tier 2: Vercel same-origin /api/edge-tts fallback (genuine Gemini Puck PCM, zero Render geo-block)
    if (canUseSameOriginEdge) {
      if (await tryTtsEndpoint("/api/edge-tts", 11000)) {
        return true;
      }
    }

    if (isTurnSuperseded()) {
      return false;
    }

    // Tier 3: Connected Gemini Live Puck WebSocket. Do not report success until
    // the socket confirms that its first Puck audio chunk has actually arrived.
    const liveSock = typeof window !== "undefined" ? (window as any).dasSocket : null;
    if (
      !options?.forcePuckTts &&
      liveSock?.isSocketConnected &&
      !liveSock?.isUpstreamGeoBlocked &&
      typeof liveSock.speakVerbatim === "function"
    ) {
      const liveStarted = await new Promise<boolean>((resolve) => {
        let settled = false;
        let verbatimToken: number | undefined;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(watchdog);
          options?.signal?.removeEventListener("abort", onAbort);
          resolve(ok);
        };
        const onAbort = () => {
          liveSock.cancelPendingVerbatim?.(verbatimToken);
          finish(false);
        };
        options?.signal?.addEventListener("abort", onAbort, { once: true });
        const watchdogMs = Math.max(8000, Math.min(16000, Math.round(cleaned.length * 10 + 5000)));
        const watchdog = window.setTimeout(() => {
          liveSock.cancelPendingVerbatim?.(verbatimToken);
          finish(false);
        }, watchdogMs);
        verbatimToken = liveSock.speakVerbatim(
          cleaned,
          "coach_read",
          () => {
            if (
              speakSeq !== this.ttsSpeakSeq ||
              options?.signal?.aborted ||
              (options?.shouldContinue && !options.shouldContinue())
            ) {
              liveSock.cancelPendingVerbatim?.(verbatimToken);
              finish(false);
              return;
            }
            options?.onPlaybackStart?.();
            finish(true);
          },
          () => finish(false),
          true
        );
      });
      if (liveStarted) return true;
      if (isTurnSuperseded()) {
        return false;
      }
    }

    if (this.isAudioCtxSleeping() && !this.htmlAudioUnlockPrimed) {
      this.pendingUnlockSpeech = { text: cleaned, apiBase: effectiveApiBase };
    }
    return false;
  }

  public stopWholePcmPlayback() {
    this.liveSupersedeSeq++;
    this.lastPlaybackSuperseded = true;
    if (this.ctxStallProbeTimer !== null) {
      window.clearTimeout(this.ctxStallProbeTimer);
      this.ctxStallProbeTimer = null;
    }
    const prev = this.wholePcmSource;
    this.wholePcmSource = null;
    this.ttsTimeline = null;
    this.ttsDurationMs = 0;
    if (prev) {
      prev.onended = null;
      try {
        prev.stop();
        prev.disconnect();
      } catch (err) { logDebug("audioIO", err); }
    }
    this.stopHtmlAudioPlayback(false);
    this.notifySpeakingListeners();
  }

  public async playWholePcmBase64(
    base64Pcm: string,
    sampleRate = 24000,
    onEnded?: () => void,
    spokenText?: string,
    onPlaybackStart?: () => void
  ): Promise<boolean> {
    this.liveTurnFlushed = false;
    const float32Data = this.decodeBase64Pcm16(base64Pcm);
    if (!float32Data || float32Data.length === 0) return false;

    const rate = Math.max(8000, sampleRate);
    this.initContext();
    if (this.audioCtx && this.isAudioCtxSleeping()) {
      await Promise.race([
        this.audioCtx.resume().catch((err) => { logDebug("audioIO", err); }),
        new Promise<void>((r) => setTimeout(r, 350)),
      ]);
    }

    // Use pre-unlocked <audio> WAV fallback ONLY when WebAudio AudioContext is genuinely
    // unavailable, sleeping/suspended, or temporarily stalled (works uniformly on phone and laptop).
    if (
      this.isCtxStalled() ||
      !this.audioCtx ||
      !this.analyser ||
      this.audioCtx.state !== "running"
    ) {
      return await this.playFloatPcmViaHtmlAudio(float32Data, rate, onEnded, spokenText, onPlaybackStart);
    }

    this.clearAudioQueue(false);
    try {
      speaker?.stop?.(false);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (err) { logDebug("audioIO", err); }

    this.applyEdgeRamps(float32Data, rate);

    const buffer = this.audioCtx.createBuffer(1, float32Data.length, rate);
    buffer.getChannelData(0).set(float32Data);

    const src = this.audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    this.wholePcmSource = src;

    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    const speechSpan = this.detectSpeechSpanMs(float32Data, rate);
    this.ttsTimeline = spokenText ? buildVisemeTimeline(spokenText) : null;
    this.ttsStartPerfMs = nowPerf + speechSpan.startMs;
    this.ttsDurationMs = Math.max(120, speechSpan.durationMs);
    this.playingUntilPerfMs = nowPerf + buffer.duration * 1000;
    this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, this.playingUntilPerfMs + 260);
    src.onended = () => {
      if (this.wholePcmSource === src) {
        if (this.ctxStallProbeTimer !== null) {
          globalThis.clearTimeout(this.ctxStallProbeTimer);
          this.ctxStallProbeTimer = null;
        }
        const endNow = typeof performance !== "undefined" ? performance.now() : Date.now();
        this.wholePcmSource = null;
        this.ttsTimeline = null;
        this.ttsDurationMs = 0;
        this.playingUntilPerfMs = 0;
        this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, endNow + 260);
        this.notifySpeakingListeners();
        onEnded?.();
      }
    };
    this.notifySpeakingListeners();
    onPlaybackStart?.();
    const startCtxTime = this.audioCtx.currentTime;
    try {
      src.start(0);
    } catch {
      return await this.playFloatPcmViaHtmlAudio(float32Data, rate, onEnded, spokenText, onPlaybackStart);
    }

    // Watchdog: if Bluetooth/OS mic lock truly froze AudioContext clock, switch cleanly to <audio> WAV
    if (typeof window !== "undefined" && buffer.duration > 0.25) {
      if (this.ctxStallProbeTimer !== null) {
        window.clearTimeout(this.ctxStallProbeTimer);
      }
      const probeDelayMs = Math.min(620, Math.max(260, Math.round(buffer.duration * 650)));
      this.ctxStallProbeTimer = window.setTimeout(() => {
        this.ctxStallProbeTimer = null;
        if (this.wholePcmSource !== src) return;
        const stalled =
          !this.audioCtx ||
          this.audioCtx.state !== "running" ||
          this.audioCtx.currentTime <= startCtxTime + 0.004;
        if (stalled && this.wholePcmSource === src) {
          this.ctxStalledUntilMs = Date.now() + 15_000;
          void this.playFloatPcmViaHtmlAudio(float32Data, rate, onEnded, spokenText);
        }
      }, probeDelayMs);
    }
    return true;
  }

  private flushPendingResumeChunks() {
    if (
      !this.audioCtx ||
      this.audioCtx.state !== "running" ||
      this.isCtxStalled() ||
      this.pendingResumeChunks.length === 0
    ) {
      return;
    }
    const queued = this.pendingResumeChunks.splice(0);
    for (const item of queued) {
      this.activeTurnMode = "fallback";
      this.scheduleFallbackFloatPcm(item.pcm, item.rate);
    }
    this.notifySpeakingListeners();
  }

  // Play incoming 24kHz 16-bit PCM base64 audio via gapless AudioBufferSourceNode or mobile HTMLAudio WAV rescue
  public playPcmChunk(base64Pcm: string, sampleRate = 24000) {
    this.initContext();
    // Single-voice mutual exclusion: stop legacy Speaker, full-clip TTS, & browser TTS so 2 voices NEVER overlap
    if (this.wholePcmSource || this.htmlAudioPlaying || !this.activeTurnMode) {
      this.stopWholePcmPlayback();
      try {
        speaker?.stop?.(false);
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          window.speechSynthesis.cancel();
        }
      } catch (err) { logDebug("audioIO", err); }
    }

    this.liveTurnFlushed = false;
    const float32Data = this.decodeBase64Pcm16(base64Pcm);
    if (!float32Data) return;

    const webAudioReady =
      Boolean(this.audioCtx && this.analyser) &&
      this.audioCtx!.state === "running" &&
      !this.isCtxStalled();

    if (!webAudioReady) {
      if (this.pendingResumeChunks.length < 240) {
        this.pendingResumeChunks.push({ pcm: float32Data, rate: sampleRate });
      }
      if (this.audioCtx && !this.isCtxStalled() && this.isAudioCtxSleeping()) {
        this.audioCtx.resume().then(() => {
          this.flushPendingResumeChunks();
        }).catch((err) => { logDebug("audioIO", err); });
      }
      this.notifySpeakingListeners();
      return;
    }

    this.flushPendingResumeChunks();
    this.activeTurnMode = "fallback";
    this.scheduleFallbackFloatPcm(float32Data, sampleRate);
    this.notifySpeakingListeners();
  }

  private scheduleFallbackFloatPcm(float32Data: Float32Array, sampleRate = 24000) {
    if (!this.audioCtx || !this.analyser || float32Data.length === 0) return;
    if (this.underrunResetTimer !== null) {
      window.clearTimeout(this.underrunResetTimer);
      this.underrunResetTimer = null;
    }
    const rate = Math.max(8000, sampleRate);
    const currentTime = this.audioCtx.currentTime;
    const restartedAfterGap =
      this.activeSources.length === 0 ||
      this.nextPlayTime < currentTime + 0.004 ||
      this.nextPlayTime > currentTime + 60.0;

    if (restartedAfterGap) {
      const rampSamples = Math.min(float32Data.length >> 2, Math.round(rate * 0.004));
      for (let i = 0; i < rampSamples; i++) {
        // Raised-cosine fade-in prevents any discontinuity pop after network jitter
        float32Data[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, rampSamples)));
      }
      this.nextPlayTime = currentTime + (this.activeSources.length === 0 ? 0.14 : 0.075);
      this.liveAudioStartCtxSec = this.nextPlayTime;
    } else if (this.audioCtx.sampleRate !== rate) {
      // Micro 1.5ms raised-cosine edge taper when browser forced a 44.1/48kHz AudioContext
      const edgeSamples = Math.min(float32Data.length >> 3, Math.round(rate * 0.0015));
      for (let i = 0; i < edgeSamples; i++) {
        const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, edgeSamples)));
        float32Data[i] *= w;
        float32Data[float32Data.length - 1 - i] *= w;
      }
    }

    const audioBuffer = this.audioCtx.createBuffer(1, float32Data.length, rate);
    audioBuffer.getChannelData(0).set(float32Data);

    const source = this.audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);

    const wasIdleBeforeChunk = this.activeSources.length === 0;
    const backupCopy = !this.isCtxStalled() ? new Float32Array(float32Data) : null;
    const startAt = this.nextPlayTime;
    source.start(startAt);
    this.nextPlayTime = startAt + audioBuffer.duration;
    this.liveAudioEndCtxSec = this.nextPlayTime;
    this.activeSources.push(source);
    if (backupCopy && this.liveStreamTurnBackup.length < 240) {
      this.liveStreamTurnBackup.push({ source, pcm: backupCopy, rate });
    }
    if (wasIdleBeforeChunk && typeof window !== "undefined") {
      const probeAtCtx = currentTime;
      if (this.ctxStallProbeTimer !== null) {
        window.clearTimeout(this.ctxStallProbeTimer);
      }
      this.ctxStallProbeTimer = window.setTimeout(() => {
        this.ctxStallProbeTimer = null;
        if (this.activeSources.length === 0 || this.isCtxStalled()) return;
        const stalled =
          !this.audioCtx ||
          this.audioCtx.state !== "running" ||
          this.audioCtx.currentTime <= probeAtCtx + 0.005;
        if (stalled) {
          this.ctxStalledUntilMs = Date.now() + 4_000;
          const activeSet = new Set(this.activeSources);
          const rescued = this.liveStreamTurnBackup
            .filter((b) => activeSet.has(b.source))
            .map(({ pcm, rate }) => ({ pcm, rate }));
          this.liveStreamTurnBackup = [];
          for (const s of this.activeSources) {
            try {
              s.onended = null;
              s.stop();
              s.disconnect();
            } catch (err) { logDebug("audioIO", err); }
          }
          this.activeSources = [];
          this.pendingResumeChunks.push(...rescued);
          if (this.liveTurnFlushed) {
            this.flushAudioPlayer();
          }
        } else {
          this.liveStreamTurnBackup = [];
        }
      }, 1500);
    }

    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    const totalRemainingMs = Math.max(0, (this.nextPlayTime - currentTime) * 1000);
    this.playingUntilPerfMs = Math.max(this.playingUntilPerfMs, nowPerf + totalRemainingMs);
    this.echoGuardUntilPerfMs = Math.max(this.echoGuardUntilPerfMs, this.playingUntilPerfMs + 260);

    source.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== source);
      this.liveStreamTurnBackup = this.liveStreamTurnBackup.filter((b) => b.source !== source);
      if (this.activeSources.length === 0) {
        this.liveStreamTurnBackup = [];
        if (this.ctxStallProbeTimer !== null && !this.isCtxStalled()) {
          window.clearTimeout(this.ctxStallProbeTimer);
          this.ctxStallProbeTimer = null;
        }
        if (this.underrunResetTimer !== null) {
          window.clearTimeout(this.underrunResetTimer);
        }
        // Grace period prevents brief mid-sentence network jitter from resetting speaking/lip-sync state
        this.underrunResetTimer = window.setTimeout(() => {
          this.underrunResetTimer = null;
          if (this.activeSources.length === 0 && !this.wholePcmSource) {
            this.activeTurnMode = null;
            this.playingUntilPerfMs = 0;
            this.liveAudioStartCtxSec = 0;
            this.liveAudioEndCtxSec = 0;
            this.liveSpokenChars = 0;
            this.liveLastFramePerfMs = 0;
            this.notifySpeakingListeners();
          }
        }, 350);
      }
      this.notifySpeakingListeners();
    };
  }

  public flushAudioPlayer() {
    this.liveTurnFlushed = true;
    if (this.pendingResumeChunks.length > 0) {
      if (
        this.audioCtx &&
        this.audioCtx.state === "running" &&
        !this.isCtxStalled()
      ) {
        this.flushPendingResumeChunks();
      } else {
        const queued = this.pendingResumeChunks.splice(0);
        const totalLen = queued.reduce((sum, item) => sum + item.pcm.length, 0);
        if (totalLen > 0) {
          const merged = new Float32Array(totalLen);
          let offset = 0;
          let sampleRate = queued[0]?.rate || 24000;
          for (const item of queued) {
            merged.set(item.pcm, offset);
            offset += item.pcm.length;
            if (item.rate) sampleRate = item.rate;
          }
          const spokenTxt = this.liveTranscriptText || undefined;
          void this.playFloatPcmViaHtmlAudio(merged, sampleRate, undefined, spokenTxt);
        }
      }
    }
    if (this.playerReady && this.playerNode) {
      this.playerNode.port.postMessage({ type: "drain" });
    } else if (!this.playerFailed && this.playerInitPromise) {
      this.pendingDrain = true;
    }
  }

  // Returns true while DAS is actively playing or draining audio (prevents mid-sentence speaker echo cuts)
  public isSpeaking(): boolean {
    if (this.htmlAudioPlaying) {
      return true;
    }
    if (this.audioCtx && this.isAudioCtxSleeping()) {
      return false;
    }
    if (this.wholePcmSource || this.workletPlaying || this.pendingWorkletChunks.length > 0) {
      return true;
    }
    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowPerf < this.playingUntilPerfMs + 90) {
      return true;
    }
    if (this.activeSources.length === 0 && !this.wholePcmSource && !this.workletPlaying && this.pendingWorkletChunks.length === 0) {
      this.playingUntilPerfMs = 0;
    }
    if (!this.audioCtx) return false;
    if (this.audioCtx.currentTime > this.nextPlayTime + 0.12) {
      this.activeSources = [];
      this.liveStreamTurnBackup = [];
      return false;
    }
    return this.activeSources.length > 0 && this.nextPlayTime > this.audioCtx.currentTime;
  }

  // Returns 0..1 playback progress of the currently playing whole-clip Puck TTS narration (for live PPT presenter sync)
  public getPlaybackProgressFraction(): number {
    if ((!this.wholePcmSource && !this.htmlAudioPlaying) || this.ttsDurationMs <= 0) return 0;
    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowPerf <= this.ttsStartPerfMs) return 0.01;
    return Math.max(0.01, Math.min(1, (nowPerf - this.ttsStartPerfMs) / this.ttsDurationMs));
  }

  // Clear audio queue immediately when user genuinely interrupts DAS or starts a new turn
  public clearAudioQueue(invalidatePendingSpeak = true) {
    if (invalidatePendingSpeak) {
      this.ttsSpeakSeq++;
    }
    if (this.ctxStallProbeTimer !== null) {
      globalThis.clearTimeout(this.ctxStallProbeTimer);
      this.ctxStallProbeTimer = null;
    }
    if (this.underrunResetTimer !== null) {
      globalThis.clearTimeout(this.underrunResetTimer);
      this.underrunResetTimer = null;
    }
    this.bargeEchoLevel = 0;
    this.bargeCalibMs = 0;
    this.stopHtmlAudioPlayback(false);
    this.activeTurnMode = null;
    this.workletPlaying = false;
    this.pendingWorkletChunks = [];
    this.pendingResumeChunks = [];
    this.liveStreamTurnBackup = [];
    this.liveTurnFlushed = false;
    this.pendingDrain = false;
    const prevWhole = this.wholePcmSource;
    this.wholePcmSource = null;
    this.ttsTimeline = null;
    this.ttsDurationMs = 0;
    this.liveTranscriptText = "";
    this.liveVisemeTimeline = null;
    this.liveAudioStartCtxSec = 0;
    this.liveAudioEndCtxSec = 0;
    this.liveSpokenChars = 0;
    this.liveLastFramePerfMs = 0;
    if (prevWhole) {
      prevWhole.onended = null;
      try {
        prevWhole.stop();
        prevWhole.disconnect();
      } catch (err) { logDebug("audioIO", err); }
    }
    if (this.playerNode) {
      try {
        this.playerNode.port.postMessage({ type: "clear" });
      } catch (err) { logDebug("audioIO", err); }
    }
    this.activeSources.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped sources
      }
    });
    this.activeSources = [];
    this.playingUntilPerfMs = 0;
    this.echoGuardUntilPerfMs = 0;
    if (this.audioCtx) {
      this.nextPlayTime = this.audioCtx.currentTime;
    }
    this.notifySpeakingListeners();
  }

  private async switchAwayFromDeadMic(
    onPcmChunk: (base64Pcm: string) => void,
    options?: MicCaptureOptions
  ) {
    try {
      const { inputs } = await this.listAudioDevices();
      const currentLower = this.activeMicLabel.toLowerCase();
      const candidates = inputs.filter(
        (d) =>
          d.deviceId &&
          d.deviceId !== "default" &&
          d.deviceId !== "communications" &&
          d.deviceId !== options?.deviceId &&
          d.label.toLowerCase() !== currentLower
      );
      if (candidates.length === 0) return;

      // Prefer active Microphone Array / Bluetooth / USB over unconnected jack labels
      candidates.sort((a, b) => {
        const score = (lbl: string) => {
          const l = lbl.toLowerCase();
          if (l.includes("array") || l.includes("internal") || l.includes("realtek") && !l.includes("headset")) return 3;
          if (l.includes("hands-free") || l.includes("buds") || l.includes("airpods") || l.includes("bluetooth") || l.includes("usb")) return 2;
          return 1;
        };
        return score(b.label) - score(a.label);
      });

      const chosen = candidates[0];
      options?.onAutoDeviceSwitch?.(chosen);
      await this.startMicCapture(onPcmChunk, {
        ...options,
        deviceId: chosen.deviceId,
        rawMode: false,
      });
    } catch (err) { logDebug("audioIO", err); }
  }

  private processCapturedFloatFrame(
    monoInput: Float32Array,
    inputSampleRate: number,
    onPcmChunk: (base64Pcm: string) => void,
    options?: MicCaptureOptions,
    token?: number
  ) {
    if (token !== undefined && token !== this.captureToken) return;

    // 1st-order DC high-pass filter strips 3.5mm jack DC offset & 50/60Hz electrical hum
    let prevX = this.dcPrevX;
    let prevY = this.dcPrevY;
    const filtered = new Float32Array(monoInput.length);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < monoInput.length; i++) {
      const x = monoInput[i];
      const y = x - prevX + 0.992 * prevY;
      prevX = x;
      prevY = y;
      filtered[i] = y;
      const ay = y < 0 ? -y : y;
      if (ay > peak) peak = ay;
      sum += y * y;
    }
    this.dcPrevX = prevX;
    this.dcPrevY = prevY;

    const rms = Math.sqrt(sum / Math.max(1, filtered.length));
    const frameMs = (filtered.length / Math.max(8000, inputSampleRate)) * 1000;

    // Detect truly dead / muted jack (digital flatline peak < 0.00004) vs quiet active mic
    if (peak < 0.00004) {
      this.zeroSignalMs += frameMs;
    } else {
      this.zeroSignalMs = 0;
    }

    // Bi-directional adaptive ambient noise floor with low ceiling so earphones & phone mics stay unclipped
    if (rms > 0.00008) {
      if (rms < this.noiseFloor) {
        this.noiseFloor = Math.max(0.0004, this.noiseFloor * 0.85 + rms * 0.15);
      } else if (rms < 0.006 && this.gateHoldMs <= 0) {
        this.noiseFloor = Math.min(0.0020, this.noiseFloor * 0.992 + rms * 0.008);
      }
    }
    const speechThreshold = Math.min(0.0032, Math.max(0.0009, this.noiseFloor * 1.45));
    if (rms >= speechThreshold) {
      this.speechOnsetFrames = Math.min(10, this.speechOnsetFrames + 1);
      this.speechFramesInUtterance += 1;
      this.postSpeechSilenceMs = 0;
      if (this.inUtterance || this.speechOnsetFrames >= 2 || rms >= speechThreshold * 1.2) {
        this.gateHoldMs = 400;
      }
    } else {
      this.speechOnsetFrames = Math.max(0, this.speechOnsetFrames - 1);
      if (this.gateHoldMs > 0) {
        this.gateHoldMs = Math.max(0, this.gateHoldMs - frameMs);
      }
      if (this.speechFramesInUtterance >= 3) {
        this.postSpeechSilenceMs += frameMs;
      }
    }
    const gateOpen =
      this.gateHoldMs > 0 || (this.speechFramesInUtterance >= 3 && this.postSpeechSilenceMs < 520);

    // Smooth adaptive speech boost so soft earphone/laptop voices reach clear Gemini Live & fallback STT levels
    if (gateOpen && rms >= speechThreshold && rms < 0.10) {
      const targetGain = Math.min(3.6, 0.10 / Math.max(rms, 0.005));
      this.softGain = this.softGain * 0.68 + targetGain * 0.32;
    } else if (rms >= 0.10) {
      this.softGain = this.softGain * 0.7 + 1.0 * 0.3;
    } else {
      this.softGain = this.softGain * 0.9 + 1.0 * 0.1;
    }

    const meterLevel = gateOpen
      ? Math.min(1.0, rms * this.softGain * 6.5)
      : Math.min(0.14, rms * 4.0);
    this.micVolume = Math.max(meterLevel, this.micVolume * 0.65);

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (options?.onSignalStatus && now - this.lastUiStatusAt >= 120) {
      this.lastUiStatusAt = now;
      options.onSignalStatus({
        rms,
        volume: this.micVolume,
        silentMs: this.zeroSignalMs,
        rawFallbackUsed: this.rawFallbackAttempted,
        deviceLabel: this.activeMicLabel,
      });
    }

    // If desktop jack / default device has 0.0000 digital flatline for 2.5s, switch to active hardware mic (skip on mobile to avoid mid-turn restarts)
    const isMobileDevice =
      typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (this.zeroSignalMs > 4500 && !this.deviceFallbackAttempted && !isMobileDevice) {
      this.deviceFallbackAttempted = true;
      options?.onVoiceHealthAlert?.({
        issue: "dead_accessory_mic",
        deviceLabel: this.activeMicLabel || "Audio Input",
        volumePercent: 0,
      });
      void this.switchAwayFromDeadMic(onPcmChunk, options).catch((err) => { logDebug("audioIO", err); });
      return;
    }

    // Track very faint / low-volume input (~20% volume on earphones, buds, or headphones)
    if (rms >= 0.0004 && rms < 0.011 && !this.isSpeaking()) {
      this.weakSignalMs += frameMs;
      const nowAlert = Date.now();
      const cooldownOk = nowAlert - this.lastHealthAlertAt > 25000;
      const thresholdMs = this.hadHealthySignal ? 2200 : 4200;
      if (this.weakSignalMs > thresholdMs && cooldownOk) {
        this.lastHealthAlertAt = nowAlert;
        this.weakSignalMs = 0;
        const estPct = Math.max(5, Math.min(25, Math.round((rms / 0.05) * 100)));
        options?.onVoiceHealthAlert?.({
          issue: "low_volume",
          deviceLabel: this.activeMicLabel || "Connected Headset/Earphones",
          volumePercent: estPct,
        });
      }
    } else if (rms >= 0.014 && !this.isSpeaking()) {
      this.weakSignalMs = 0;
      this.hadHealthySignal = true;
    }

    // Echo & Keyboard-Click Shield: keep trailing speaker echo suppressed while allowing fast user barge-in
    const suppressRequested = options?.shouldSuppressEcho?.() ?? false;
    const echoActive =
      this.isSpeaking() ||
      now < this.echoGuardUntilPerfMs + (isMobileDevice ? 100 : 0) ||
      suppressRequested;
    // Barge-in: natural human speech ("stop", "wait", follow-up question) while DAS is talking or buffering
    if (options?.onBargeIn && (this.isSpeaking() || suppressRequested)) {
      const bargePcm = downsampleTo16k(filtered, inputSampleRate, Math.max(1.0, this.softGain), true);
      if (bargePcm.length > 0) {
        this.bargePreRoll.push(encodeInt16ToBase64(bargePcm));
        if (this.bargePreRoll.length > 8) this.bargePreRoll.shift();
      }
      const echoBase = this.bargeEchoLevel;
      // First 140ms of playback calibrates speaker-echo floor under browser AEC.
      const calibrating = this.bargeCalibMs < 140;
      if (calibrating) {
        this.bargeCalibMs += frameMs;
        this.bargeEchoLevel = echoBase === 0 ? rms : echoBase * 0.7 + rms * 0.3;
      }
      const bargeThreshold = Math.max(0.018, echoBase * 1.6);
      const loud = !calibrating && rms >= bargeThreshold;
      if (!loud && !calibrating) {
        // After calibration, only quiet (non-interruption) frames update the baseline.
        this.bargeEchoLevel = echoBase === 0 ? rms : echoBase * 0.97 + rms * 0.03;
      }
      this.bargeInMs = loud ? this.bargeInMs + frameMs : Math.max(0, this.bargeInMs - frameMs * 1.2);
      if (this.bargeInMs >= 110) {
        this.bargeInMs = 0;
        const buffered = this.bargePreRoll;
        this.bargePreRoll = [];
        this.bargeEchoLevel = 0;
        this.bargeCalibMs = 0;
        this.echoGuardUntilPerfMs = 0;
        options.onBargeIn();
        // Forward the triggering speech frames immediately so Gemini hears the interruption + question.
        for (const chunk of buffered) onPcmChunk(chunk);
        // Mark an utterance as started so the Render fallback still gets onSpeechIdle -> audio_stream_end.
        this.inUtterance = true;
        this.speechFramesInUtterance = 3;
        this.postSpeechSilenceMs = 0;
        this.gateHoldMs = 400;
        options.onSpeechStart?.();
        return;
      }
    } else {
      this.bargeInMs = 0;
      this.bargePreRoll = [];
      this.bargeEchoLevel = 0;
      this.bargeCalibMs = 0;
    }
    const typingSuppressed = now < this.typingSuppressUntilMs && !this.inUtterance;
    if (echoActive || typingSuppressed) {
      this.speechOnsetFrames = 0;
      this.speechFramesInUtterance = 0;
      this.postSpeechSilenceMs = 0;
      this.gateHoldMs = 0;
      this.inUtterance = false;
      this.tailSilenceSentMs = 0;
      this.preRollChunks = [];
      return;
    }

    // Gemini Live owns VAD in continuous mode. Keep sending real 16kHz PCM frames (including
    // silence) so a slightly quiet voice or a local threshold mismatch cannot silently drop speech.
    // We still use the local detector only for HUD state; it never gates the audio sent upstream.
    if (options?.continuousStream) {
      if (!this.inUtterance && gateOpen) {
        this.inUtterance = true;
        options.onSpeechStart?.();
      } else if (this.inUtterance && this.speechFramesInUtterance >= 3 && this.postSpeechSilenceMs >= 520) {
        this.inUtterance = false;
        this.speechFramesInUtterance = 0;
        this.postSpeechSilenceMs = 0;
        this.gateHoldMs = 0;
        options.onSpeechIdle?.();
      }

      const livePcm = downsampleTo16k(filtered, inputSampleRate, Math.max(1.0, this.softGain), true);
      if (livePcm.length > 0) {
        onPcmChunk(encodeInt16ToBase64(livePcm));
      }
      return;
    }

    // Hybrid VAD end-of-speech flush after 520ms crisp natural silence for instant reply start without cutting words
    if (this.speechFramesInUtterance >= 3 && this.postSpeechSilenceMs >= 520) {
      this.speechFramesInUtterance = 0;
      this.postSpeechSilenceMs = 0;
      this.gateHoldMs = 0;
      this.inUtterance = false;
      const silentPcm = downsampleTo16k(filtered, inputSampleRate, 1.0, false);
      if (silentPcm.length > 0) {
        onPcmChunk(encodeInt16ToBase64(silentPcm));
      }
      options?.onSpeechIdle?.();
      return;
    }

    // Keep real audio in pre-roll (never digital-zero pre-roll frames!) so word starts are preserved cleanly
    const pcm16 = downsampleTo16k(filtered, inputSampleRate, Math.max(1.1, this.softGain), true);
    if (pcm16.length === 0) return;

    const b64 = encodeInt16ToBase64(pcm16);

    if (!this.inUtterance && !gateOpen) {
      this.preRollChunks.push(b64);
      if (this.preRollChunks.length > 5) {
        this.preRollChunks.shift();
      }
      return;
    }

    if (!this.inUtterance) {
      this.inUtterance = true;
      this.tailSilenceSentMs = 0;
      options?.onSpeechStart?.();
      for (const pre of this.preRollChunks) {
        onPcmChunk(pre);
      }
      this.preRollChunks = [];
    }
    onPcmChunk(b64);
  }

  public isMicTrackLive(): boolean {
    if (!this.micStream) return false;
    const tracks = this.micStream.getAudioTracks();
    return tracks.length > 0 && tracks.some((t) => t.readyState === "live" && !t.muted);
  }

  // Start capturing 16kHz PCM audio across all hardware (Bluetooth buds, headphones, earphones, built-in mic)
  public async startMicCapture(
    onPcmChunk: (base64Pcm: string) => void,
    options?: MicCaptureOptions
  ) {
    this.stopMicCapture();
    const token = ++this.captureToken;
    this.zeroSignalMs = 0;
    this.weakSignalMs = 0;
    this.softGain = 1.0;
    this.dcPrevX = 0;
    this.dcPrevY = 0;
    this.noiseFloor = 0.0012;
    this.gateHoldMs = 0;
    this.inUtterance = false;
    this.speechFramesInUtterance = 0;
    this.postSpeechSilenceMs = 0;
    this.tailSilenceSentMs = 0;
    this.preRollChunks = [];
    this.bargePreRoll = [];
    this.bargeEchoLevel = 0;
    this.bargeCalibMs = 0;
    this.lastUiStatusAt = 0;
    this.speechOnsetFrames = 0;
    this.rawFallbackAttempted = Boolean(options?.rawMode);
    if (!options?.deviceId) {
      this.deviceFallbackAttempted = false;
    }

    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    const raw = Boolean(options?.rawMode);
    const devConstraint = options?.deviceId
      ? { deviceId: { ideal: options.deviceId } }
      : {};

    let acquiredStream: MediaStream;
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...devConstraint,
          echoCancellation: !raw,
          noiseSuppression: !raw,
          autoGainControl: !raw,
          channelCount: { ideal: 1 },
        },
      });
    } catch {
      try {
        acquiredStream = await navigator.mediaDevices.getUserMedia({
          audio: options?.deviceId ? { deviceId: { ideal: options.deviceId } } : true,
        });
      } catch (err) {
        acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        void err;
      }
    }

    if (this.captureToken !== token) {
      acquiredStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (err) { logDebug("audioIO", err); }
      });
      return;
    }
    this.micStream = acquiredStream;

    // Re-init playback context AFTER Bluetooth HFP/mobile microphone acquisition so output routing stays active without hanging
    this.initContext();
    if (this.audioCtx && (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted")) {
      await Promise.race([
        this.audioCtx.resume().catch((err) => { logDebug("audioIO", err); }),
        new Promise<void>((r) => setTimeout(r, 300)),
      ]);
    }

    if (this.captureToken !== token) {
      acquiredStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (err) { logDebug("audioIO", err); }
      });
      if (this.micStream === acquiredStream) {
        this.micStream = null;
      }
      return;
    }

    const tracks = acquiredStream.getAudioTracks();
    this.activeMicLabel = tracks[0]?.label || "Default Microphone";
    if (tracks[0]) {
      tracks[0].onended = () => {
        if (this.captureToken === token && this.micStream) {
          this.startMicCapture(onPcmChunk, {
            ...options,
            deviceId: undefined,
          }).catch((err) => { logDebug("audioIO", err); });
        }
      };
    }

    this.micCtx = new AudioContextClass({ latencyHint: "interactive" });
    if (this.micCtx.state === "suspended" || (this.micCtx.state as string) === "interrupted") {
      await Promise.race([
        this.micCtx.resume().catch((err) => { logDebug("audioIO", err); }),
        new Promise<void>((r) => setTimeout(r, 400)),
      ]);
    }
    if (this.audioCtx && this.isAudioCtxSleeping()) {
      void this.audioCtx.resume().catch((err) => { logDebug("audioIO", err); });
    }

    const inputSampleRate = this.micCtx.sampleRate;
    const source = this.micCtx.createMediaStreamSource(this.micStream);
    this.micSource = source;

    // Watchdog keeps both mic and speaker contexts awake across Windows/MacBook/iOS BT transitions
    this.keepaliveTimer = window.setInterval(() => {
      if (this.micCtx && (this.micCtx.state === "suspended" || (this.micCtx.state as string) === "interrupted")) {
        this.micCtx.resume().catch((err) => { logDebug("audioIO", err); });
      }
      if (this.audioCtx && (this.audioCtx.state === "suspended" || (this.audioCtx.state as string) === "interrupted")) {
        this.audioCtx.resume().then(() => this.flushPendingResumeChunks()).catch((err) => { logDebug("audioIO", err); });
      }
    }, 1200);

    // Primary path: inline Blob AudioWorkletNode (instant <20ms load without extra network fetch) -> ScriptProcessor fallback
    let workletReady = false;
    if (this.micCtx.audioWorklet && typeof Blob !== "undefined") {
      try {
        const loadWorklet = async () => {
          if (!this.micCtx?.audioWorklet) throw new Error("No AudioWorklet");
          const blob = new Blob([MIC_WORKLET_CODE], { type: "application/javascript" });
          this.workletBlobUrl = URL.createObjectURL(blob);
          await this.micCtx.audioWorklet.addModule(this.workletBlobUrl);
        };
        await Promise.race([
          loadWorklet(),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error("AudioWorklet addModule timeout")), 600)
          ),
        ]);
        if (this.captureToken !== token || !this.micCtx) return;

        this.workletNode = new AudioWorkletNode(this.micCtx, "das-mic-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          channelCountMode: "explicit",
        });
        this.workletNode.port.onmessage = (evt) => {
          const mono = new Float32Array(evt.data);
          this.processCapturedFloatFrame(mono, inputSampleRate, onPcmChunk, options, token);
        };
        const silentSink = this.micCtx.createGain();
        silentSink.gain.value = 0;
        source.connect(this.workletNode);
        this.workletNode.connect(silentSink);
        silentSink.connect(this.micCtx.destination);
        workletReady = true;
      } catch (err) {
        console.warn("AudioWorklet fallback to ScriptProcessor:", err);
      }
    }

    if (!workletReady) {
      const bufferSize = 2048;
      this.processor = this.micCtx.createScriptProcessor(bufferSize, 1, 1);
      this.processor.onaudioprocess = (event) => {
        const buf = event.inputBuffer;
        const ch0 = buf.getChannelData(0);
        const mono = new Float32Array(ch0.length);
        const channels = Math.max(1, buf.numberOfChannels);
        for (let i = 0; i < ch0.length; i++) {
          let sum = 0;
          for (let ch = 0; ch < channels; ch++) {
            sum += buf.getChannelData(ch)[i] || 0;
          }
          mono[i] = sum / channels;
        }
        this.processCapturedFloatFrame(mono, inputSampleRate, onPcmChunk, options, token);
      };
      const silentSink = this.micCtx.createGain();
      silentSink.gain.value = 0;
      source.connect(this.processor);
      this.processor.connect(silentSink);
      silentSink.connect(this.micCtx.destination);
    }
  }

  public stopMicCapture() {
    this.captureToken++;
    if (this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch (err) { logDebug("audioIO", err); }
      this.workletNode = null;
    }
    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch (err) { logDebug("audioIO", err); }
      this.workletBlobUrl = null;
    }
    if (this.processor) {
      try {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      } catch (err) { logDebug("audioIO", err); }
      this.processor = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch (err) { logDebug("audioIO", err); }
      this.micSource = null;
    }
    if (this.micStream) {
      try {
        this.micStream.getTracks().forEach((track) => track.stop());
      } catch (err) { logDebug("audioIO", err); }
      this.micStream = null;
    }
    if (this.micCtx) {
      const ctxToClose = this.micCtx;
      this.micCtx = null;
      void ctxToClose.close().catch((err) => { logDebug("audioIO", err); });
    }
    this.micVolume = 0;
    this.activeMicLabel = "";
  }
}

export const audioEngine = new AudioEngine();
clearAudioEngineHook = () => audioEngine.clearAudioQueue();
audioEngineSpeakingHook = () => audioEngine.isSpeaking();
export { AudioEngine as BrowserAudioLoop };
export function getLiveAudioVolume(): number {
  return getUnifiedSpeechFormants().volume;
}

/**
 * Unifies live WebAudio PCM output (Gemini Live / Puck TTS) into normalized 60fps vocal
 * formants (including F2 low/high) + phonetic visemes so 3D hologram lip-sync opens, rounds,
 * widens, and closes in exact sync with Puck speech.
 */
export function getUnifiedSpeechFormants(_nowSec?: number): {
  volume: number;
  low: number;
  mid: number;
  high: number;
  zcr: number;
  f2Low: number;
  f2High: number;
  isSpeaking: boolean;
  viseme?: VisemeWeights | null;
} {
  const f = audioEngine.getSpeechFormants();
  if (f.isSpeaking && f.volume > 0.01) {
    return {
      volume: f.volume,
      low: f.low,
      mid: f.mid,
      high: f.high,
      zcr: f.zcr,
      f2Low: f.f2Low,
      f2High: f.f2High,
      isSpeaking: true,
      viseme: f.viseme ?? null,
    };
  }

  return {
    volume: 0,
    low: 0,
    mid: 0,
    high: 0,
    zcr: 0,
    f2Low: 0,
    f2High: 0,
    isSpeaking: false,
    viseme: null,
  };
}
