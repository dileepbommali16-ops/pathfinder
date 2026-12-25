export function dedupeLiveTranscript(text: string): string {
  if (!text) return "";

  const cleaned = text
    .split("|||")[0]
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, " ")
    .replace(/[*_`~#>]/g, " ")
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/\b([A-Za-z]{2,})(?:\s+\1\b)+/gi, "$1");

  const content = cleaned.trimEnd();
  const trailingWhitespace = cleaned.slice(content.length);
  const sentenceParts: string[] = [];
  let partStart = 0;

  let index = 0;
  while (index < content.length) {
    if (
      content[index] !== "." &&
      content[index] !== "!" &&
      content[index] !== "?"
    ) {
      index++;
      continue;
    }

    let partEnd = index + 1;
    while (
      content[partEnd] === "." ||
      content[partEnd] === "!" ||
      content[partEnd] === "?"
    ) {
      partEnd++;
    }

    sentenceParts.push(content.slice(partStart, partEnd));
    partStart = partEnd;
    index = partEnd;
  }

  if (partStart < content.length) {
    sentenceParts.push(content.slice(partStart));
  }

  const deduplicatedParts: string[] = [];

  for (const sentence of sentenceParts) {
    const normalized = sentence.trim();
    const previous = deduplicatedParts.length
      ? deduplicatedParts[deduplicatedParts.length - 1].trim()
      : "";

    if (
      normalized.length >= 7 &&
      previous.toLowerCase() === normalized.toLowerCase()
    ) {
      continue;
    }

    deduplicatedParts.push(sentence);
  }

  return (deduplicatedParts.join("") + trailingWhitespace).trimStart();
}

// Words that mean the user actually asked to move around the website (mirrors backend live_proxy).
const NAVIGATION_INTENT_RX =
  /\b(?:open|go to|goto|show|navigate|switch|next|previous|prev|back to|slides?|tour|take me|walk me through|present|demo|scroll|focus|dashboard|chupinchu|vellu)\b/;

const SLIDE_CHANGING_ACTIONS = new Set([
  "navigate",
  "guided_tour",
  "front_to_back",
  "back_to_front",
  "next_slide",
  "prev_slide",
  "previous_slide",
  "first_slide",
  "last_slide",
  "focus_das",
  "show_dashboard",
]);

export const NAV_NOT_REQUESTED = Object.freeze({ ok: false, reason: "navigation not requested" });

export const DAS_RECONNECTING_MESSAGE = "DAS is reconnecting, one moment…";

export const HUD_TRANSIENT_RX =
  /^(?:\[Interrupted|Mic paused|DAS Ready|Ready —|Online —|Listening|Connecting|DAS Speaking|DAS is reconnecting|Thinking &|Executing request)/;

/** True when text is a transient HUD status indicator rather than an assistant reply. */
export function isTransientHudStatus(text: string | null | undefined): boolean {
  return HUD_TRANSIENT_RX.test((text || "").trim());
}

/** True when the latest user utterance asks to open, switch, or tour slides. */
export function isNavigationRequest(text: string | null | undefined): boolean {
  const clean = (text || "").toLowerCase().replace(/\s+/g, " ").trim();
  return NAVIGATION_INTENT_RX.test(clean);
}

/** True for model tool calls that would switch the visible slide or start a tour. */
export function isSlideChangingToolCall(name: string, args: Record<string, unknown> | null | undefined): boolean {
  if (name === "navigate_dashboard_tab" || name === "return_to_dashboard") return true;
  if (name !== "control_website" && name !== "navigate_ui") return false;
  const action = String(args?.action ?? "").toLowerCase().trim();
  return SLIDE_CHANGING_ACTIONS.has(action) || String(args?.route ?? "").trim().length > 0;
}

/** Guard for model-initiated slide changes: allowed only when the user asked to navigate. */
export function shouldBlockModelNavigation(
  name: string,
  args: Record<string, unknown> | null | undefined,
  latestUserUtterance: string | null | undefined
): boolean {
  return isSlideChangingToolCall(name, args) && !isNavigationRequest(latestUserUtterance);
}

export interface HudTurn {
  role: "user" | "assistant";
  content: string;
  source?: "ai" | "fallback";
}

/** Earlier HUD turns, without the trailing turns the HUD already shows as the live "You"/"DAS" rows. */
export function getEarlierHudTurns(
  history: readonly HudTurn[],
  currentUser: string,
  currentAgent: string,
  max = 6
): HudTurn[] {
  // The live boxes below already show the newest pair; the live text may be longer than the
  // stored copy while streaming, so match on equal OR prefix instead of exact equality.
  const same = (a: string, b: string) => {
    const x = a.trim();
    const y = b.trim();
    return Boolean(x && y) && (x === y || x.startsWith(y) || y.startsWith(x));
  };
  let end = history.length;
  let hidUser = false;
  let hidAgent = false;
  while (end > 0 && (!hidUser || !hidAgent)) {
    const turn = history[end - 1];
    if (turn.role === "assistant" && !hidAgent && same(turn.content, currentAgent)) hidAgent = true;
    else if (turn.role === "user" && !hidUser && same(turn.content, currentUser)) hidUser = true;
    else break;
    end--;
  }
  return history
    .slice(0, end)
    .filter((t) => t.content.trim() && !(t.role === "assistant" && isTransientHudStatus(t.content)))
    .slice(-max);
}