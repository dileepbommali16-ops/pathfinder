/** Non-fatal failures (storage blocked, already-closed resources): visible in development only. */
export function ignoreError(error: unknown): void {
  if (import.meta.env.DEV) console.debug("[ignored]", error);
}
