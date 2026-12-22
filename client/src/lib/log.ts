/**
 * Lightweight client logging helpers.
 * - `logDebug`: logs only in development mode (no-op in production bundles).
 * - `logError`: always logs errors for diagnostics.
 */

const isDev = Boolean(import.meta.env?.DEV);

export function logDebug(context: string, detail?: unknown): void {
  if (!isDev) return;
  if (detail !== undefined) {
    console.debug(`[${context}]`, detail);
  } else {
    console.debug(`[${context}]`);
  }
}

export function logError(context: string, error?: unknown): void {
  if (error !== undefined) {
    console.error(`[${context}]`, error);
  } else {
    console.error(`[${context}]`);
  }
}
