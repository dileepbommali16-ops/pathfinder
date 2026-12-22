import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runCodeWithParallelFallback } from "../lib/compileRace";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("runCodeWithParallelFallback (backend-only /api/compile routing)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns backend /api/compile result directly and never calls external browser compilers", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      return jsonResponse({ success: true, output: "Hello Primary", stderr: "", engine: "backend-fast" });
    });

    const result = await runCodeWithParallelFallback({
      apiBase: "https://api.example.com/",
      language: "c",
      code: "int main(){return 0;}",
      fallbackDelayMs: 4000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.output).toBe("Hello Primary");
    expect(result.engine).toBe("backend-fast");
    expect(calledUrls).toEqual(["https://api.example.com/api/compile"]);
  });

  it("does not leak code to godbolt.org or emkc.org when /api/compile is slow and still accepts slow backend response", async () => {
    const calledUrls: string[] = [];
    let resolvePrimary!: (res: Response) => void;

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      return new Promise<Response>((resolve) => {
        resolvePrimary = resolve;
      });
    });

    const promise = runCodeWithParallelFallback({
      apiBase: "https://api.example.com",
      language: "c",
      code: "int main(){}",
      fallbackDelayMs: 4000,
      overallTimeoutMs: 65000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await vi.advanceTimersByTimeAsync(10000);
    expect(calledUrls).toEqual(["https://api.example.com/api/compile"]);

    resolvePrimary(jsonResponse({ success: true, output: "Backend Eventually Won", stderr: "", engine: "backend" }));
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(result.output).toBe("Backend Eventually Won");
    expect(calledUrls).toEqual(["https://api.example.com/api/compile"]);
  });

  it("times out cleanly when /api/compile exceeds overallTimeoutMs", async () => {
    let requestAborted = false;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {
        requestAborted = true;
      });
      return new Promise<Response>(() => {});
    });

    const promise = runCodeWithParallelFallback({
      apiBase: "https://api.example.com",
      language: "python",
      code: "print(1)",
      overallTimeoutMs: 5000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await vi.advanceTimersByTimeAsync(5100);
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(result.engine).toBe("timeout");
    expect(requestAborted).toBe(true);
  });

  it("returns clear error result when /api/compile fails with HTTP 503", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return jsonResponse({ detail: "Service unavailable" }, 503);
    });

    const result = await runCodeWithParallelFallback({
      apiBase: "https://api.example.com",
      language: "c",
      code: "int main(){}",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Service unavailable");
    expect(result.engine).toBe("error");
    expect(calledUrls).toEqual(["https://api.example.com/api/compile"]);
  });
});
