import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const srcRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(srcRoot, "../..");

describe("Mobile/PC Puck Audio Playback & Gemini 4 Live Upgrade", () => {
  const originalWindow = (globalThis as any).window;
  const originalAudio = (globalThis as any).Audio;
  const originalAudioContext = (globalThis as any).AudioContext;
  const originalWebkitAudioContext = (globalThis as any).webkitAudioContext;
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    (globalThis as any).window = globalThis;
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
    (globalThis as any).Audio = originalAudio;
    (globalThis as any).AudioContext = originalAudioContext;
    (globalThis as any).webkitAudioContext = originalWebkitAudioContext;
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it("plays Puck PCM via HTMLAudio WAV fallback when AudioContext stays suspended", async () => {
    const playedBlobs: Blob[] = [];
    const createdUrls: string[] = [];

    class FakeHtmlAudio {
      preload = "";
      volume = 1;
      src = "";
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn().mockResolvedValue(undefined);
      pause = vi.fn();
      removeAttribute = vi.fn();
      load = vi.fn();
    }

    const suspendedCtx = {
      state: "suspended",
      sampleRate: 24000,
      currentTime: 0,
      resume: vi.fn().mockResolvedValue(undefined),
      createAnalyser: () => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.18,
        frequencyBinCount: 512,
        connect: vi.fn(),
        getByteTimeDomainData: vi.fn(),
        getByteFrequencyData: vi.fn(),
      }),
      createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
      createBuffer: vi.fn(() => ({
        duration: 0.25,
        getChannelData: () => new Float32Array(6000),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
        onended: null,
      })),
      destination: {},
    };

    (globalThis as any).Audio = FakeHtmlAudio;
    (globalThis as any).AudioContext = function () {
      return suspendedCtx;
    };
    URL.createObjectURL = vi.fn((blob: Blob) => {
      playedBlobs.push(blob);
      const u = `blob:mock-${playedBlobs.length}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn();

    const { audioEngine } = await import("@/agent/audioIO");
    const samples = new Int16Array(2400);
    for (let i = 0; i < samples.length; i++) samples[i] = i % 2 === 0 ? 1800 : -1800;
    const pcmB64 = Buffer.from(samples.buffer).toString("base64");

    let playbackStarted = false;
    const ok = await audioEngine.playWholePcmBase64(
      pcmB64,
      24000,
      undefined,
      "Hello Boss, testing Puck audio",
      () => {
        playbackStarted = true;
      }
    );

    expect(ok).toBe(true);
    expect(playbackStarted).toBe(true);
    expect(audioEngine.isSpeaking()).toBe(true);
    expect(createdUrls.length).toBeGreaterThan(0);

    const lastBlob = playedBlobs[playedBlobs.length - 1];
    const headerBuf = Buffer.from(await lastBlob.arrayBuffer());
    expect(headerBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(headerBuf.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(headerBuf.subarray(36, 40).toString("ascii")).toBe("data");
    expect(headerBuf.readUInt32LE(24)).toBe(24000);

    audioEngine.clearAudioQueue();
    expect(audioEngine.isSpeaking()).toBe(false);
  });

  it("rescues suspended streaming Live chunks on flushAudioPlayer via WAV playback", async () => {
    const playMock = vi.fn().mockResolvedValue(undefined);
    const createdUrls: string[] = [];

    class FakeHtmlAudio {
      preload = "";
      volume = 1;
      src = "";
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = playMock;
      pause = vi.fn();
      removeAttribute = vi.fn();
      load = vi.fn();
    }

    (globalThis as any).Audio = FakeHtmlAudio;
    (globalThis as any).AudioContext = function () {
      return {
        state: "interrupted",
        sampleRate: 24000,
        currentTime: 0,
        resume: vi.fn().mockResolvedValue(undefined),
        createAnalyser: () => ({
          fftSize: 1024,
          smoothingTimeConstant: 0.18,
          frequencyBinCount: 512,
          connect: vi.fn(),
        }),
        createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
        createBuffer: vi.fn(() => ({
          duration: 0.1,
          getChannelData: () => new Float32Array(2400),
        })),
        createBufferSource: vi.fn(() => ({
          buffer: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null,
        })),
        destination: {},
      };
    };
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:stream-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn();

    const { audioEngine } = await import("@/agent/audioIO");
    const samples = new Int16Array(1200).fill(900);
    const chunkB64 = Buffer.from(samples.buffer).toString("base64");

    audioEngine.clearAudioQueue();
    audioEngine.playPcmChunk(chunkB64, 24000);
    audioEngine.playPcmChunk(chunkB64, 24000);
    audioEngine.flushAudioPlayer();

    await new Promise((r) => setTimeout(r, 15));
    expect(playMock).toHaveBeenCalled();
    expect(audioEngine.isSpeaking()).toBe(true);
    audioEngine.clearAudioQueue();
  });

  it("configures Gemini 4 Live primary with 3.8 fallback, v1beta, audio key, and Puck lock", () => {
    const socketSrc = fs.readFileSync(path.join(srcRoot, "agent/agentSocket.ts"), "utf-8");
    const geminiLiveSrc = fs.readFileSync(path.join(srcRoot, "agent/geminiLive.ts"), "utf-8");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
    const tokenSrc = fs.readFileSync(path.join(repoRoot, "api/edge-live-token.js"), "utf-8");
    const edgeTtsSrc = fs.readFileSync(path.join(repoRoot, "api/edge-tts.js"), "utf-8");

    expect(pkgJson.dependencies["@google/genai"]).toMatch(/^\^3\.[2-9]|^\^3\.\d{2,}/);
    expect(socketSrc).toContain('"models/gemini-4-live"');
    expect(socketSrc).toContain('"models/gemini-3.8-live"');
    expect(socketSrc).toContain('voiceName: "Puck"');
    expect(socketSrc).toContain("sendFallbackAudioEndIfNeeded");

    expect(geminiLiveSrc).toContain('apiVersion: "v1beta"');
    expect(geminiLiveSrc).toContain("gemini-4-live");
    expect(geminiLiveSrc).toContain("gemini-3.8-live");
    expect(geminiLiveSrc).not.toMatch(/sendRealtimeInput\(\{\s*media:/);

    expect(layoutSrc).toContain("sendFallbackAudioEndIfNeeded()");
    expect(tokenSrc).toContain('"models/gemini-4-live"');
    expect(tokenSrc).toContain('"models/gemini-3.8-live"');
    expect(edgeTtsSrc).toContain("synthesizeViaLiveWs");
    expect(edgeTtsSrc).toContain('"gemini-4-live"');
    expect(edgeTtsSrc).toContain('"gemini-3.8-live"');
  });

  it("uses edge-tts Wave 1 Live WebSocket Puck primary (not unary voice) so Turn 1 matches Turn 2+", async () => {
    process.env.GEMINI_API_KEY = "test-edge-live-key";
    const originalWs = (globalThis as any).WebSocket;
    const fakePcm = Buffer.alloc(4800, 12);

    class FakeServerWs {
      onopen: (() => void) | null = null;
      onmessage: ((evt: any) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((evt: any) => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      send(raw: string) {
        const parsed = JSON.parse(raw);
        if (parsed.setup) {
          expect(parsed.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Puck");
          this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });
        } else if (parsed.clientContent) {
          this.onmessage?.({
            data: JSON.stringify({
              serverContent: {
                modelTurn: { parts: [{ inlineData: { data: fakePcm.toString("base64") } }] },
                turnComplete: true,
              },
            }),
          });
        }
      }
      close() {}
    }

    (globalThis as any).WebSocket = FakeServerWs;
    const fetchSpy = vi.fn().mockResolvedValue(new Response("rate limited", { status: 429 }));
    globalThis.fetch = fetchSpy as any;

    try {
      const edgeTts = await import(pathToFileURL(path.join(repoRoot, "api/edge-tts.js")).href);
      const req = new Request("https://example.com/api/edge-tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://example.com",
          "x-real-ip": "127.0.0.55",
        },
        body: JSON.stringify({ text: "Hi Boss! What can I do for you?" }),
      });
      const resp = await edgeTts.POST(req);
      const data = await resp.json();
      expect(resp.status).toBe(200);
      expect(data.status).toBe("ok");
      expect(data.voice).toBe("Puck");
      expect(data.pcm_base64).toBeTruthy();
      expect(data.sample_rate).toBe(24000);
      // Wave 1 must synthesize via Live WebSocket Puck WITHOUT calling unary fetch first
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).WebSocket = originalWs;
    }
  });
});
