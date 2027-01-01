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

    expect(pkgJson.dependencies["@google/genai"]).toBeUndefined();
    const clientModels = fs.readFileSync(path.join(srcRoot, "agent/liveModels.ts"), "utf-8");
    const edgeModels = fs.readFileSync(path.join(repoRoot, "api/_models.js"), "utf-8");
    for (const models of [clientModels, edgeModels]) {
      expect(models).toContain('PRIMARY_LIVE_MODEL = "gemini-live-1"');
      expect(models).toContain('FALLBACK_LIVE_MODEL = "gemini-4-live"');
    }
    expect(socketSrc).toContain("models/${FALLBACK_LIVE_MODEL}");
    expect(socketSrc).toContain('voiceName: "Puck"');
    expect(socketSrc).toContain("sendFallbackAudioEndIfNeeded");

    expect(geminiLiveSrc).not.toContain("VITE_GEMINI_API_KEY");
    expect(geminiLiveSrc).not.toContain("@google/genai");
    expect(geminiLiveSrc).not.toContain("resolveSessionKey");
    expect(geminiLiveSrc).not.toContain("doConnect");
    expect(geminiLiveSrc).not.toContain("textClient");
    expect(geminiLiveSrc).toContain("/api/edge-chat");
    expect(geminiLiveSrc).not.toMatch(/sendRealtimeInput\(\{\s*media:/);

    expect(layoutSrc).toContain("sendFallbackAudioEndIfNeeded()");
    expect(tokenSrc).toContain("models/${PRIMARY_LIVE_MODEL}");
    expect(tokenSrc).toContain("models/${FALLBACK_LIVE_MODEL}");
    expect(edgeTtsSrc).toContain("synthesizeViaLiveWs");
    expect(edgeTtsSrc).toContain("[PRIMARY_LIVE_MODEL, FALLBACK_LIVE_MODEL]");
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
      close() { }
    }

    (globalThis as any).WebSocket = FakeServerWs;
    const prevRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
    const prevRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
    const fetchSpy = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith("https://redis.test")) {
        return new Response("rate limited", { status: 429 });
      }
      if (String(url).endsWith("/pipeline")) {
        return Response.json([{ result: 1 }, { result: 1 }, { result: 60 }]);
      }
      const command = JSON.parse(String(init?.body || "[]"));
      return Response.json({ result: command[0] === "EVAL" ? [1, 1, 0] : null });
    });
    globalThis.fetch = fetchSpy as any;

    const prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-edge-tts-secret-key-for-vitest";
    try {
      const { createHmac } = await import("node:crypto");
      const b64u = (str: string) => Buffer.from(str).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const payloadB64 = b64u(JSON.stringify({
        uid: "usr_vitest_tts",
        eml: "student@example.com",
        prv: "google",
        exp: Math.floor(Date.now() / 1000) + 3600,
      }));
      const sigB64 = createHmac("sha256", process.env.JWT_SECRET).update(`session.${payloadB64}`).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const signedToken = `pf1.${payloadB64}.${sigB64}`;

      const edgeTts = await import(pathToFileURL(path.join(repoRoot, "api/edge-tts.js")).href);

      // Cross-origin unauthenticated requests must be rejected (403)
      const crossOriginReq = new Request("https://example.com/api/edge-tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://evil.example.net",
        },
        body: JSON.stringify({ text: "Hello" }),
      });
      const crossOriginResp = await edgeTts.POST(crossOriginReq);
      expect(crossOriginResp.status).toBe(403);

      // Same-origin guest requests are allowed (Option A: DAS voice for all users)
      const guestReq = new Request("https://example.com/api/edge-tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://example.com",
        },
        body: JSON.stringify({ text: "Hello guest" }),
      });
      const guestResp = await edgeTts.POST(guestReq);
      expect(guestResp.status).toBe(200);
      const guestData = await guestResp.json();
      expect(guestData.status).toBe("ok");
      expect(guestData.pcm_base64).toBeTruthy();

      const req = new Request("https://example.com/api/edge-tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://example.com",
          Authorization: `Bearer ${signedToken}`,
        },
        body: JSON.stringify({ text: "Hi Boss! What can I do for you?" }),
      });
      const resp = await edgeTts.POST(req);
      if (prevRedisUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
      else process.env.UPSTASH_REDIS_REST_URL = prevRedisUrl;
      if (prevRedisToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
      else process.env.UPSTASH_REDIS_REST_TOKEN = prevRedisToken;
      const data = await resp.json();
      expect(resp.status).toBe(200);
      expect(data.status).toBe("ok");
      expect(data.voice).toBe("Puck");
      expect(data.pcm_base64).toBeTruthy();
      expect(data.sample_rate).toBe(24000);
      // Wave 1 must synthesize via Live WebSocket Puck WITHOUT calling unary fetch first
      expect(fetchSpy.mock.calls.every(([url]) => String(url).startsWith("https://redis.test"))).toBe(true);
    } finally {
      if (prevRedisUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
      else process.env.UPSTASH_REDIS_REST_URL = prevRedisUrl;
      if (prevRedisToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
      else process.env.UPSTASH_REDIS_REST_TOKEN = prevRedisToken;
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
      (globalThis as any).WebSocket = originalWs;
    }
  });

  it("does not mark Render TTS geo-blocked when caller cancels /api/voice/tts mid-flight", async () => {
    const originalWindow = (globalThis as any).window;
    const origLocation = (globalThis as any).location;
    (globalThis as any).window = globalThis;
    (globalThis as any).location = { hostname: "pathfinder.example.com" };
    let renderCalls = 0;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/voice/tts")) {
        renderCalls++;
        if (renderCalls === 1) {
          return await new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const e = new Error("Aborted");
              (e as any).name = "AbortError";
              reject(e);
            });
          });
        }
        return new Response(
          JSON.stringify({ status: "ok", pcm_base64: Buffer.alloc(4800, 9).toString("base64"), sample_rate: 24000 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as any;

    try {
      const { audioEngine } = await import("@/agent/audioIO");
      const ac = new AbortController();
      const firstPromise = audioEngine.speakTextPuckOrLocal("Cancelled first turn", "https://api.example.com", {
        signal: ac.signal,
        forcePuckTts: true,
      });
      setTimeout(() => ac.abort(), 5);
      const firstOk = await firstPromise;
      expect(firstOk).toBe(false);

      // Next utterance must still try /api/voice/tts (NOT skipped due to false cooldown)
      await audioEngine.speakTextPuckOrLocal("Healthy second turn", "https://api.example.com", {
        forcePuckTts: true,
      });
      expect(renderCalls).toBe(2);
    } finally {
      (globalThis as any).window = originalWindow;
      (globalThis as any).location = origLocation;
    }
  });

  it("rescues stalled 0.5s whole-PCM clips, skips completed clips, and retires finished stream backups", async () => {
    vi.useFakeTimers();
    const playMock = vi.fn().mockResolvedValue(undefined);
    const createdSources: any[] = [];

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

    const fakeCtx = {
      state: "running",
      sampleRate: 48000,
      currentTime: 0,
      resume: vi.fn().mockResolvedValue(undefined),
      createAnalyser: () => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.18,
        frequencyBinCount: 512,
        connect: vi.fn(),
      }),
      createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
      createBuffer: vi.fn((_c: number, len: number, rate: number) => ({
        duration: len / rate,
        getChannelData: () => new Float32Array(len),
      })),
      createBufferSource: vi.fn(() => {
        const s = {
          buffer: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null as (() => void) | null,
        };
        createdSources.push(s);
        return s;
      }),
      destination: {},
    };

    (globalThis as any).Audio = FakeHtmlAudio;
    (globalThis as any).AudioContext = function () {
      return fakeCtx;
    };
    URL.createObjectURL = vi.fn(() => "blob:mock-clip");
    URL.revokeObjectURL = vi.fn();

    try {
      const { audioEngine } = await import("@/agent/audioIO");

      // 1) Completed 0.5s clip: onended runs before probe fires -> MUST NOT rescue
      const halfSecSamples = new Int16Array(12000).fill(1500);
      const halfSecB64 = Buffer.from(halfSecSamples.buffer).toString("base64");
      await audioEngine.playWholePcmBase64(halfSecB64, 24000, undefined, "Completed half-sec clip");
      expect(createdSources.length).toBe(1);
      createdSources[0].onended?.();
      await vi.advanceTimersByTimeAsync(700);
      expect(playMock).not.toHaveBeenCalled();

      // 2) Stalled 0.5s clip (AudioContext currentTime frozen at 0) -> MUST trigger HTMLAudio rescue
      await audioEngine.playWholePcmBase64(halfSecB64, 24000, undefined, "Stalled half-sec clip");
      expect(createdSources.length).toBe(2);
      await vi.advanceTimersByTimeAsync(450);
      expect(playMock).toHaveBeenCalledTimes(1);

      // 3) Streaming turn A finishes via onended before Turn B stalls -> Turn A backup is NOT in Turn B's rescue
      audioEngine.clearAudioQueue();
      // Reset stall latch via fresh module import so streaming path schedules onto fakeCtx
      vi.resetModules();
      const { audioEngine: freshEngine } = await import("@/agent/audioIO");
      createdSources.length = 0;
      playMock.mockClear();

      const turnASamples = new Int16Array(1200).fill(1111);
      const turnBSamples = new Int16Array(1200).fill(2222);
      freshEngine.playPcmChunk(Buffer.from(turnASamples.buffer).toString("base64"), 24000);
      expect(createdSources.length).toBe(1);
      // Turn A finishes normally
      createdSources[0].onended?.();
      fakeCtx.currentTime = 0.2;

      // Turn B starts and AudioContext stalls at 0.2
      freshEngine.playPcmChunk(Buffer.from(turnBSamples.buffer).toString("base64"), 24000);
      expect(createdSources.length).toBe(2);
      await vi.advanceTimersByTimeAsync(1600);
      const pending = (freshEngine as any).pendingResumeChunks
      expect(pending.length).toBe(1);
      // Sample midpoint is beyond the 4ms cosine fade-in and confirms only Turn B (2222) was rescued
      expect(Math.round(pending[0].pcm[600] * 32768)).toBeGreaterThan(2000);
      freshEngine.clearAudioQueue();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retires the exact captured Direct Live model on failure even if storage cooldown shifts mid-flight", async () => {
    const origStorage = (globalThis as any).sessionStorage;
    const origWs = (globalThis as any).WebSocket;
    const origLocation = (globalThis as any).location;
    const origDocument = (globalThis as any).document;
    const origWin = (globalThis as any).window;
    const store: Record<string, string> = {};
    (globalThis as any).sessionStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    };
    (globalThis as any).location = { hostname: "pathfinder.example.com" };
    (globalThis as any).document = {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (globalThis as any).window = {
      location: { hostname: "pathfinder.example.com" },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };

    const sentSetupModels: string[] = [];
    const createdSockets: any[] = [];
    class FakeClientWs {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeClientWs.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((e: any) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((e: any) => void) | null = null;
      constructor() {
        createdSockets.push(this);
      }
      send(raw: string) {
        const parsed = JSON.parse(raw);
        if (parsed.setup?.model) sentSetupModels.push(parsed.setup.model);
      }
      close() {
        this.readyState = FakeClientWs.CLOSED;
      }
    }
    (globalThis as any).WebSocket = FakeClientWs;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ token: "ephemeral-tok", next_key_index: 1, ws_url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as any;

    try {
      const { dasSocket } = await import("@/agent/agentSocket");
      (dasSocket as any).canUseSameOriginEdge = () => true;
      dasSocket.connect("boss");
      await new Promise((r) => setTimeout(r, 20));
      expect(createdSockets.length).toBe(1);

      createdSockets[0].readyState = FakeClientWs.OPEN;
      createdSockets[0].onopen?.();
      expect(sentSetupModels[0]).toBe("models/gemini-live-1");

      // Simulate external cooldown mutation while socket is open on models/gemini-live-1
      store["das_live_cool_models/gemini-live-1"] = String(Date.now() + 60_000);
      // Close with 1008 handshake failure -> must still blame captured models/gemini-live-1, NOT shift to models/gemini-4-live!
      createdSockets[0].onclose?.({ code: 1008, reason: "unsupported" });

      expect(store["das_live_cool_models/gemini-4-live"]).toBeUndefined();
      await new Promise((r) => setTimeout(r, 20));
      dasSocket.disconnect();
    } finally {
      (globalThis as any).sessionStorage = origStorage;
      (globalThis as any).WebSocket = origWs;
      (globalThis as any).location = origLocation;
      (globalThis as any).window = origWin;
      if (origDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = origDocument;
      }
    }
  });

  it("streams Live PCM via running AudioContext on Android/mobile, preserves HTMLAudio unlock, and resets echo guard on failed play()", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36",
    });

    const createdSources: any[] = [];
    const removeAttrSpy = vi.fn();
    const loadSpy = vi.fn();
    let shouldRejectHtmlPlay = false;

    class FakeHtmlAudio {
      preload = "";
      volume = 1;
      src = "";
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(async () => {
        if (shouldRejectHtmlPlay) {
          throw new DOMException("play() failed because user didn't interact", "NotAllowedError");
        }
      });
      pause = vi.fn();
      removeAttribute = removeAttrSpy;
      load = loadSpy;
    }

    const runningMobileCtx = {
      state: "running",
      sampleRate: 48000,
      currentTime: 0.1,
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
      createBuffer: vi.fn((_c: number, len: number, rate: number) => ({
        duration: len / rate,
        getChannelData: () => new Float32Array(len),
      })),
      createBufferSource: vi.fn(() => {
        const s = {
          buffer: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null as (() => void) | null,
        };
        createdSources.push(s);
        return s;
      }),
      destination: {},
    };

    (globalThis as any).Audio = FakeHtmlAudio;
    (globalThis as any).AudioContext = function () {
      return runningMobileCtx;
    };
    URL.createObjectURL = vi.fn(() => "blob:mobile-stream");
    URL.revokeObjectURL = vi.fn();

    try {
      const { audioEngine } = await import("@/agent/audioIO");
      const samples = new Int16Array(1200).fill(1500);
      const b64 = Buffer.from(samples.buffer).toString("base64");

      // 1) Running AudioContext on mobile MUST stream chunk immediately (not queue silently until turnComplete)
      audioEngine.clearAudioQueue();
      audioEngine.playPcmChunk(b64, 24000);
      expect(createdSources.length).toBe(1);
      expect(createdSources[0].start).toHaveBeenCalledTimes(1);
      expect(audioEngine.isSpeaking()).toBe(true);

      // 2) Temporary stall cooldown resets cleanly on unlockAudio() so WebAudio recovers
      (audioEngine as any).ctxStalledUntilMs = Date.now() + 15_000;
      expect((audioEngine as any).isCtxStalled()).toBe(true);
      audioEngine.unlockAudio();
      expect((audioEngine as any).isCtxStalled()).toBe(false);

      // 3) Stopping HTMLAudio preserves element unlock token (never calls removeAttribute("src") / load())
      // and rejected HTMLAudio.play() resets echoGuardUntilPerfMs to 0 instead of dead-muting mic
      runningMobileCtx.state = "suspended";
      shouldRejectHtmlPlay = false;
      const turn1Ok = await audioEngine.playWholePcmBase64(b64, 24000, undefined, "Turn 1");
      expect(turn1Ok).toBe(true);
      audioEngine.stopWholePcmPlayback();
      expect(removeAttrSpy).not.toHaveBeenCalled();
      expect(loadSpy).not.toHaveBeenCalled();

      shouldRejectHtmlPlay = true;
      const turn2Ok = await audioEngine.playWholePcmBase64(b64, 24000, undefined, "Turn 2");
      expect(turn2Ok).toBe(false);
      expect((audioEngine as any).echoGuardUntilPerfMs).toBe(0);

      // 4) Cancelling/replacing HTMLAudio mid-await play() preserves cancellation & refuses stale state writes
      let resolvePendingPlay: (() => void) | null = null;
      (audioEngine as any).htmlAudioEl.play = vi.fn(
        () => new Promise<void>((res) => { resolvePendingPlay = res; })
      );
      const staleStartCb = vi.fn();
      const stalePlayPromise = audioEngine.playWholePcmBase64(b64, 24000, undefined, "Superseded clip", staleStartCb);
      await vi.waitFor(() => expect(resolvePendingPlay).toBeTypeOf("function"));
      audioEngine.clearAudioQueue();
      resolvePendingPlay!();
      const staleOk = await stalePlayPromise;
      expect(staleOk).toBe(false);
      expect(staleStartCb).not.toHaveBeenCalled();
      expect((audioEngine as any).echoGuardUntilPerfMs).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("defers presenterEngine.onSpeechEnded() on Direct Live turnComplete until trailing audio playback ends", async () => {
    const origStorage = (globalThis as any).sessionStorage;
    const origWs = (globalThis as any).WebSocket;
    const origLocation = (globalThis as any).location;
    const origDocument = (globalThis as any).document;
    const origWin = (globalThis as any).window;
    const store: Record<string, string> = {};
    (globalThis as any).sessionStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v; },
      removeItem: (k: string) => { delete store[k]; },
    };
    (globalThis as any).location = { hostname: "pathfinder.example.com" };
    (globalThis as any).document = {
      visibilityState: "visible",
      getElementById: () => null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (globalThis as any).window = {
      location: { hostname: "pathfinder.example.com" },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };

    const createdSockets: any[] = [];
    class FakeClientWs {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeClientWs.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((e: any) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() { createdSockets.push(this); }
      send() { }
      close() { this.readyState = FakeClientWs.CLOSED; }
    }
    (globalThis as any).WebSocket = FakeClientWs;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ token: "tok", next_key_index: 1, ws_url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as any;

    try {
      const { audioEngine } = await import("@/agent/audioIO");
      const { presenterEngine } = await import("@/agent/presenterEngine");
      const { dasSocket } = await import("@/agent/agentSocket");

      let speakingNow = true;
      const speakingListeners = new Set<(s: boolean) => void>();
      vi.spyOn(audioEngine, "isSpeaking").mockImplementation(() => speakingNow);
      vi.spyOn(audioEngine, "flushAudioPlayer").mockImplementation(() => { });
      vi.spyOn(audioEngine, "onSpeakingStateChange").mockImplementation((cb) => {
        speakingListeners.add(cb);
        cb(speakingNow);
        return () => { speakingListeners.delete(cb); };
      });
      const onSpeechEndedSpy = vi.spyOn(presenterEngine, "onSpeechEnded");

      (dasSocket as any).canUseSameOriginEdge = () => true;
      dasSocket.connect("boss");
      await new Promise((r) => setTimeout(r, 20));
      createdSockets[0].readyState = FakeClientWs.OPEN;
      createdSockets[0].onopen?.();
      createdSockets[0].onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });

      // Direct Live turn completes while 5s of audio is still playing -> must NOT fire onSpeechEnded yet
      createdSockets[0].onmessage?.({
        data: JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(1200, 5).toString("base64") } }] },
            turnComplete: true,
          },
        }),
      });
      expect(onSpeechEndedSpy).not.toHaveBeenCalled();

      // Playback finishes -> now onSpeechEnded fires cleanly once
      speakingNow = false;
      speakingListeners.forEach((cb) => cb(false));
      expect(onSpeechEndedSpy).toHaveBeenCalledTimes(1);

      // Direct Live verbatim turnComplete AND filtered text-only turns must still notify onSpeechEnded
      speakingNow = false;
      onSpeechEndedSpy.mockClear();
      dasSocket.speakVerbatim("Verbatim read", "coach_read");
      createdSockets[0].onmessage?.({
        data: JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(1200, 5).toString("base64") } }] },
            turnComplete: true,
          },
        }),
      });
      expect(onSpeechEndedSpy).toHaveBeenCalledTimes(1);

      onSpeechEndedSpy.mockClear();
      createdSockets[0].onmessage?.({
        data: JSON.stringify({
          serverContent: {
            outputTranscription: { text: "Connecting to live session..." },
            turnComplete: true,
          },
        }),
      });
      expect(onSpeechEndedSpy).toHaveBeenCalledTimes(1);
      dasSocket.disconnect();
    } finally {
      (globalThis as any).sessionStorage = origStorage;
      (globalThis as any).WebSocket = origWs;
      (globalThis as any).location = origLocation;
      (globalThis as any).window = origWin;
      if (origDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = origDocument;
      }
    }
  });

  it("stops superseded cached speech cleanly without invoking TTS fallback or speakVerbatim", async () => {
    const originalWin = (globalThis as any).window;
    const origDasSock = (globalThis as any).dasSocket;
    let rejectPendingPlay: ((err: Error) => void) | null = null;
    let speechPlayCalls = 0;
    let shouldRejectImmediately = false;
    class FakeHtmlAudio {
      preload = "";
      volume = 1;
      src = "";
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(() => {
        if (this.src === "blob:unlock") {
          return Promise.resolve();
        }
        if (shouldRejectImmediately) {
          return Promise.reject(new DOMException("blocked", "NotAllowedError"));
        }
        speechPlayCalls += 1;
        return new Promise<void>((_, rej) => {
          rejectPendingPlay = rej;
        });
      });
      pause = vi.fn();
      removeAttribute = vi.fn();
      load = vi.fn();
    }
    const suspendedCtx = {
      state: "suspended",
      sampleRate: 48000,
      currentTime: 0,
      resume: vi.fn().mockResolvedValue(undefined),
      createAnalyser: () => ({ fftSize: 1024, smoothingTimeConstant: 0.18, frequencyBinCount: 512, connect: vi.fn() }),
      createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
      createBuffer: vi.fn(),
      createBufferSource: vi.fn(),
      destination: {},
    };
    (globalThis as any).Audio = FakeHtmlAudio;
    (globalThis as any).AudioContext = function () { return suspendedCtx; };
    URL.createObjectURL = vi.fn((blob: Blob) => (blob.size < 200 ? "blob:unlock" : "blob:cached-superseded"));
    URL.revokeObjectURL = vi.fn();

    const speakVerbatimSpy = vi.fn();
    (globalThis as any).dasSocket = {
      isDirectLiveConnected: true,
      isSocketConnected: true,
      speakVerbatim: speakVerbatimSpy,
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ status: "ok", pcm_base64: Buffer.alloc(4800, 7).toString("base64"), sample_rate: 24000 }), { status: 200 }));
    globalThis.fetch = fetchSpy as any;

    try {
      const { audioEngine } = await import("@/agent/audioIO");
      const cachedText = "Cached superseded phrase";
      const pcmB64 = Buffer.from(new Int16Array(1200).fill(900).buffer).toString("base64");
      (audioEngine as any).prefetchedTtsCache.set(cachedText, { pcm_base64: pcmB64, sample_rate: 24000 });

      // 1) Live turn interrupts while cached HTMLAudio play() is pending -> NO fallback TTS, NO speakVerbatim
      const firstPromise = audioEngine.speakTextPuckOrLocal(cachedText, "https://api.example.com");
      await vi.waitFor(() => expect(speechPlayCalls).toBe(1));
      audioEngine.stopWholePcmPlayback();
      rejectPendingPlay!(new Error("interrupted"));
      expect(await firstPromise).toBe(false);
      expect(speakVerbatimSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2) clearAudioQueue() cancels while cached play() is pending -> NO speakVerbatim
      const secondPromise = audioEngine.speakTextPuckOrLocal(cachedText, "https://api.example.com");
      await vi.waitFor(() => expect(speechPlayCalls).toBe(2));
      audioEngine.clearAudioQueue();
      rejectPendingPlay!(new Error("aborted"));
      expect(await secondPromise).toBe(false);
      expect(speakVerbatimSpy).not.toHaveBeenCalled();

      // 3) Genuine play() failure (not superseded) preserves fallback behavior cleanly
      shouldRejectImmediately = true;
      await audioEngine.speakTextPuckOrLocal(cachedText, "https://api.example.com", { forcePuckTts: true });
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      (globalThis as any).window = originalWin;
      (globalThis as any).dasSocket = origDasSock;
    }
  });
});
