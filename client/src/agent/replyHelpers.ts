import { HonorificKey, getRememberedGuestName, normalizeQueryForMatch, stripLeadingGreetingPrefix } from "@/lib/auth";
import { dedupeLiveTranscript } from "./transcriptUtils";
import { isPlaceholderCandidateName } from "@/types/profile";
import { navigateToBlueprintOnScreen } from "./toolRunner";

export function getInitialGreeting(_roleKey: HonorificKey): string {
  return "Ready — Say 'Hi' or ask anything.";
}

export function isPureHiGreeting(text: string): boolean {
  return /^\s*(?:(?:hi+|hello+|hey+|namaste|good\s*(?:morning|afternoon|evening)|yo+|hola|sup|hai+|hlo+|namaskaram)(?:\s+(?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?|das(?:\s+ai)?)[\s!.,?]*$/i.test(
    (text || "").trim()
  );
}

export function cleanHudReplyText(raw: string): string {
  if (!raw) return "";
  if (typeof window !== "undefined") {
    const actionRegex = /<!--\s*ACTION:\s*(\{[\s\S]*?\})\s*-->/g;
    let m: RegExpExecArray | null = null;
    while ((m = actionRegex.exec(raw)) !== null) {
      try {
        const parsed = JSON.parse(m[1]);
        if (parsed?.type === "NAVIGATE_TAB" && parsed?.target) {
          window.dispatchEvent(new CustomEvent("das-navigate", { detail: { tab: parsed.target } }));
        } else if (parsed?.type === "HIGHLIGHT_PROJECT" && parsed?.target) {
          navigateToBlueprintOnScreen(String(parsed.target));
        } else if (parsed?.type === "OPEN_MODAL" && parsed?.target === "one_page_resume") {
          window.dispatchEvent(new CustomEvent("das-open-resume-builder"));
        } else if (parsed?.type === "UPDATE_PROFILE" && parsed?.field) {
          window.dispatchEvent(
            new CustomEvent("das-update-profile", {
              detail: { field: parsed.field, value: parsed.value },
            })
          );
        } else if (parsed?.type === "SCROLL_TO" && parsed?.target) {
          const targetStr = String(parsed.target).trim();
          const el =
            document.getElementById(targetStr.replace(/^#/, "")) ||
            (() => {
              try {
                return document.querySelector(targetStr);
              } catch {
                return null;
              }
            })();
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
        } else if (parsed?.type === "SET_FILTER" && parsed?.target) {
          window.dispatchEvent(
            new CustomEvent("das-set-filter", {
              detail: { target: parsed.target, value: parsed.value },
            })
          );
        }
      } catch {
        // Ignore malformed action tag
      }
    }
  }
  return dedupeLiveTranscript(raw).trim();
}

export function isAgentNameQuery(text: string): boolean {
  const clean = normalizeQueryForMatch(stripLeadingGreetingPrefix(text, true));
  return /^(?:what(?:'s|\s+is)\s+(?:your|ur)\s+name|who\s+are\s+(?:you|u)|tell\s+me\s+(?:your|ur)\s+name|nee\s+peru\s+enti|your\s+name)$/i.test(
    clean
  );
}

export function isCapabilitiesQuery(text: string): boolean {
  const clean = normalizeQueryForMatch(stripLeadingGreetingPrefix(text, true));
  return /^(?:(?:what|wt|wht)\s+(?:all\s+)?(?:(?:can|do|will)\s+(?:you|u)|(?:you|u)(?:\s+(?:can|will))?)\s+do(?:\s+(?:for\s+me|here|on\s+this\s+website|in\s+this\s+website))?|what\s+are\s+(?:your|ur)\s+capabilit\w*|how\s+can\s+(?:you|u)\s+help(?:\s+me)?|nuvvu\s+em\s+chey\w*|em\s+cheyyagalav\w*)$/i.test(
    clean
  );
}

export function getExactCapabilitiesReply(roleKey: HonorificKey): string {
  const titles: Partial<Record<HonorificKey, string>> = { boss: "Boss", madam: "Madam", sir: "Sir" };
  const addr = titles[roleKey] ?? (getRememberedGuestName() || "there");
  return (
    `I'm DAS, your Pathfinder voice assistant, ${addr}. ` +
    `I can navigate and explain all 6 slides when you ask, audit your resume and target job descriptions, ` +
    `open our 11-language online compiler to write, fix, edit, and run code, update your CGPA or profile live, ` +
    `coach you through mock interviews and project defense, and answer real-world questions honestly — ` +
    `just tell me whichever slide or task you want me to open.`
  );
}

/** Name on the guest's stored profile/session ("Guest Student" for a plain guest login). */
export function getStoredGuestProfileName(): string {
  if (typeof window === "undefined") return "";
  try {
    const draft = JSON.parse(localStorage.getItem("pathfinder_profile_draft") || "{}");
    return String(draft?.fullName || localStorage.getItem("userName") || "").trim();
  } catch {
    // Blocked storage or a corrupt draft simply means no stored name is known.
    return "";
  }
}

export function getExactHiReply(roleKey: HonorificKey, greetCount: number): string {
  if (roleKey === "guest") {
    const storedName = getStoredGuestProfileName();
    const savedName =
      getRememberedGuestName() || (isPlaceholderCandidateName(storedName) ? "" : storedName);
    if (savedName) {
      return greetCount <= 0
        ? `Hi ${savedName}! What can I do for you?`
        : `Hi ${savedName}, I'm right here!`;
    }
    if (storedName) {
      // Known guest session ("Guest Student"): greet without asking for a name.
      return greetCount <= 0 ? "Hi! What can I do for you?" : "Hi there, I'm right here!";
    }
    return greetCount <= 0
      ? "Hi! What can I do for you? May I know your name?"
      : "Hi there! What can I do for you? Tell me your name once and I'll remember it!";
  }
  if (greetCount <= 0) {
    if (roleKey === "madam") return "Hi Madam! What can I do for you?";
    if (roleKey === "sir") return "Hi Sir! What can I do for you?";
    return "Hi Boss! What can I do for you?";
  }
  if (roleKey === "madam") return "Hi Madam, I'm here!";
  if (roleKey === "sir") return "Hi Sir, I'm here!";
  return "Hi Boss, I'm here!";
}

// Loaded on demand so three.js is not part of the first page download.
