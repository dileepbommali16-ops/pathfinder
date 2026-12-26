import { API_BASE, apiFetch } from "@/lib/apiClient";
import { logDebug } from "@/lib/log";

/** Fire-and-forget health ping that wakes (or keeps awake) the backend. */
export function pingBackend(context: string): void {
  apiFetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch((err: unknown) => {
    logDebug(context, err);
  });
}
