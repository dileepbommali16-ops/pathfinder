import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, PROD_BACKEND_URL } from "@/lib/apiClient";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

describe("apiFetch backend destination check", () => {
  it.each([
    "https://evil.onrender.com/api/health",
    `${PROD_BACKEND_URL}.evil.com/api/health`,
    `https://evil.com/?next=${PROD_BACKEND_URL}/api/health`,
    "//evil.com/api/health",
  ])("forwards %s once, without retries", async (url) => {
    const spy = vi.fn(async () => new Response("", { status: 503 }));
    globalThis.fetch = spy as unknown as typeof fetch;

    const response = await apiFetch(url);

    expect(response.status).toBe(503);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(["/api/health", `${PROD_BACKEND_URL}/api/health`])("retries GET %s", async (url) => {
    vi.useFakeTimers();
    const spy = vi.fn(async () => new Response("", { status: 503 }));
    globalThis.fetch = spy as unknown as typeof fetch;

    const pending = apiFetch(url);
    await vi.runAllTimersAsync();
    await pending;

    expect(spy).toHaveBeenCalledTimes(4);
  });
});
