/**
 * authListener.ts - Auto Honorific & Server-Verified Owner Sync
 * - Runs on every page load
 * - Owner ("Boss") status comes strictly from the server-verified `is_owner` flag
 * - Auto-assigns Madam / Sir / Guest for all other sessions
 */
import { isOwnerAccount, getUserRole, getHonorificKey } from "@/lib/auth";

export function isBossUser(): boolean {
  return isOwnerAccount();
}

export function initAuthListener() {
  if (typeof window === "undefined") return;

  const applyAuth = (email?: string, username?: string) => {
    const resolved = getUserRole(email, username);
    const key = getHonorificKey(email, username);
    localStorage.setItem("das_mode", resolved.toUpperCase());
    localStorage.setItem("userRole", resolved);
    localStorage.setItem("isOwner", resolved === "Boss" ? "true" : "false");
    (window as any).DASFace?.setMood?.(key);
  };

  // Run automatically on page load
  applyAuth();

  // Listen for login/logout events
  window.addEventListener("storage", (e) => {
    if (e.key === "userEmail" || e.key === "userName" || e.key === "das_mode" || e.key === "pathfinder_user") {
      applyAuth();
    }
  });

  window.addEventListener("das:honorific-change", () => {
    applyAuth();
  });

  window.addEventListener("pathfinder_auth_change", () => {
    applyAuth();
  });
}
