import { normalizeLanguage } from "@/agent/codingStudioController";

export interface CompileRaceParams {
  apiBase: string;
  language: string;
  code: string;
  stdin?: string;
  title?: string;
  signal?: AbortSignal;
  /** @deprecated Direct browser fallbacks were removed; all execution routes through `/api/compile`. */
  fallbackDelayMs?: number;
  overallTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface CompileRaceResult {
  ok: boolean;
  output: string;
  stderr: string;
  engine: string;
  stopped?: boolean;
  error?: string;
}

/**
 * Executes code exclusively via the backend `/api/compile` endpoint,
 * respecting caller abort signals and an overall execution timeout.
 * Server-side sandbox orchestration (Godbolt / Judge0 / Piston / SQLite)
 * stays behind the backend rate limiter and security boundary.
 */
export function runCodeWithParallelFallback({
  apiBase,
  language,
  code,
  stdin = "",
  title = "Live Program",
  signal,
  overallTimeoutMs = 65000,
  fetchImpl,
}: CompileRaceParams): Promise<CompileRaceResult> {
  if (signal?.aborted) {
    return Promise.resolve({
      ok: false,
      stopped: true,
      output: "Execution stopped.",
      stderr: "",
      engine: "aborted",
    });
  }

  const fetchFn: typeof fetch = fetchImpl || fetch;
  const targetLang = normalizeLanguage(language);
  const cleanCode =
    targetLang === "java" ? code.replace(/\bpublic\s+class\b/g, "class") : code;

  return new Promise<CompileRaceResult>((resolve) => {
    const controller = new AbortController();
    let settled = false;
    let overallTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (overallTimer !== null) {
        clearTimeout(overallTimer);
        overallTimer = null;
      }
      signal?.removeEventListener("abort", onCallerAbort);
    };

    const finish = (result: CompileRaceResult, shouldAbort: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (shouldAbort) {
        controller.abort();
      }
      resolve(result);
    };

    const onCallerAbort = () => {
      finish(
        {
          ok: false,
          stopped: true,
          output: "Execution stopped.",
          stderr: "",
          engine: "aborted",
        },
        true
      );
    };

    signal?.addEventListener("abort", onCallerAbort, { once: true });

    overallTimer = setTimeout(() => {
      finish(
        {
          ok: false,
          output: "Execution timed out. Please try Run Code again.",
          stderr: "TimeoutError",
          error: "Execution timed out. Please try Run Code again.",
          engine: "timeout",
        },
        true
      );
    }, overallTimeoutMs);

    void (async () => {
      try {
        let baseEnd = apiBase.length;
        while (baseEnd > 0 && apiBase[baseEnd - 1] === "/") {
          baseEnd--;
        }
        const cleanBase = apiBase.slice(0, baseEnd);
        const res = await fetchFn(`${cleanBase}/api/compile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            language: targetLang,
            code: cleanCode,
            stdin,
            title,
          }),
        });
        if (settled) return;

        const data: any = await res.json().catch(() => null);
        if (res.ok && data && typeof data === "object") {
          const stderrText = String(data.stderr || "");
          const errRaw = String(data.error || data.detail || "");
          const ok = data.success !== false;
          const output = String(
            data.output ||
              (stderrText
                ? `Diagnostics:\n${stderrText}`
                : errRaw || "Program executed with no standard output.")
          );
          const errorMsg = ok
            ? undefined
            : String(errRaw || stderrText || output || "Compile or runtime error occurred.");
          finish(
            {
              ok,
              output,
              stderr: stderrText,
              engine: String(data.engine || "backend"),
              ...(errorMsg ? { error: errorMsg } : {}),
            },
            false
          );
          return;
        }

        const detailMsg =
          data && typeof data === "object" ? String(data.detail || data.error || "") : "";
        const errText = detailMsg || `Compiler request failed (HTTP ${res.status}).`;
        finish(
          {
            ok: false,
            output: errText,
            stderr: errText,
            error: errText,
            engine: "error",
          },
          false
        );
      } catch (err: any) {
        if (settled || controller.signal.aborted) return;
        const errText = `Compiler network error: ${err?.message || String(err)}`;
        finish(
          {
            ok: false,
            output: errText,
            stderr: errText,
            error: errText,
            engine: "error",
          },
          false
        );
      }
    })();
  });
}
