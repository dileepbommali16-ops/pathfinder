/**
 * auth.ts - Smart Identity Authorization, Guest Memory & Honorific Engine (Boss / Madam / Sir / Guest)
 */

export type HonorificTitle = "Boss" | "Madam" | "Sir" | "Guest";
export type HonorificKey = "boss" | "madam" | "sir" | "guest";

// Dileep's verified owner accounts: primary Gmail, GitHub handle/email, or full owner name.
export const OWNER_EMAIL = "dileepbommali16@gmail.com";
export const OWNER_GITHUB_HANDLE = "dileepbommali16-ops";
export const OWNER_EMAILS = [
  OWNER_EMAIL,
  `${OWNER_GITHUB_HANDLE}@users.noreply.github.com`,
  `${OWNER_GITHUB_HANDLE}@github.local`,
  "dileepbommali16@users.noreply.github.com",
];
export const GUEST_NAME_STORAGE_KEY = "das_guest_remembered_name";

const NON_NAME_WORDS = new Set([
  "hi", "hello", "hey", "hai", "hlo", "yo", "namaste", "namaskaram", "sup", "hola",
  "yes", "no", "ok", "okay", "sure", "fine", "good", "great", "nice", "awesome",
  "super", "thanks", "thank", "you", "here", "ready", "asking", "looking", "doing",
  "studying", "working", "from", "guest", "student", "sample", "candidate", "visitor",
  "boss", "sir", "madam", "mam", "das", "ai", "pathfinder", "what", "who", "where",
  "when", "why", "how", "open", "show", "pick", "select", "give", "tell", "help",
  "project", "projects", "blueprint", "blueprints", "small", "chinna", "code", "coding",
  "python", "java", "cpp", "resume", "ats", "profile", "settings", "dashboard",
  "overview", "interview", "viva", "roadmap", "cohort", "analytics", "cgpa", "branch",
  "boy", "girl", "man", "woman", "male", "female", "nothing", "none", "wait", "stop",
]);

const NAME_TRIM_CHARS = new Set([".", "'", "-"]);
const TRAILING_PUNCT_CHARS = new Set([".", "!", ",", "?"]);
const OPTIONAL_AGENT_ADDRESS_WORDS = new Set(["das", "boss", "bro", "ai", "there"]);
const GUEST_TRAILING_HONORIFICS = new Set(["here", "andi", "bro", "sir", "madam", "das"]);

export function trimEdgeChars(value: string, chars: Set<string>, leading = true, trailing = true): string {
  let start = 0;
  let end = value.length;
  if (leading) {
    while (start < end && chars.has(value[start])) {
      start++;
    }
  }
  if (trailing) {
    while (end > start && chars.has(value[end - 1])) {
      end--;
    }
  }
  return value.slice(start, end);
}

export function stripLeadingGreetingPrefix(
  value: string,
  allowYoGreeting = false
): string {
  const normalized = (value || "").trim().replace(/\s+/g, " ");
  const firstWordEnd = normalized.search(/[ ,!.-]/);
  const firstWord = (firstWordEnd === -1 ? normalized : normalized.slice(0, firstWordEnd)).toLowerCase();
  const matchesGreeting =
    /^h(?:i+|e+y+|a+i+|l+o+|e+l+o+)$/.test(firstWord) ||
    firstWord === "namaste" ||
    (allowYoGreeting && /^yo+$/.test(firstWord));
  if (!matchesGreeting || firstWordEnd === -1) {
    return normalized;
  }
  let rest = normalized.slice(firstWordEnd);
  let idx = 0;
  while (idx < rest.length && " ,!.-".includes(rest[idx])) {
    idx++;
  }
  rest = rest.slice(idx);
  const secondEnd = rest.search(/[ ,!.-]/);
  const secondWord = (secondEnd === -1 ? rest : rest.slice(0, secondEnd)).toLowerCase();
  if (OPTIONAL_AGENT_ADDRESS_WORDS.has(secondWord) && secondEnd !== -1) {
    let idx2 = secondEnd;
    while (idx2 < rest.length && " ,!.-".includes(rest[idx2])) {
      idx2++;
    }
    rest = rest.slice(idx2);
  }
  return rest;
}

export function normalizeQueryForMatch(value: string): string {
  return trimEdgeChars((value || "").trim().replace(/\s+/g, " "), TRAILING_PUNCT_CHARS, false, true).trim();
}

function normalizeHumanName(raw: string): string {
  const cleaned = (raw || "")
    .replace(/[^a-zA-Z\s.'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const tokens = cleaned
    .split(" ")
    .map((t) => trimEdgeChars(t, NAME_TRIM_CHARS))
    .filter(Boolean)
    .slice(0, 2);
  if (tokens.length === 0) return "";
  for (const tok of tokens) {
    if (tok.length < 2 || tok.length > 22) return "";
    if (NON_NAME_WORDS.has(tok.toLowerCase())) return "";
  }
  return tokens
    .map((tok) => tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase())
    .join(" ");
}

export function getRememberedGuestName(): string {
  if (typeof window === "undefined") return "";
  try {
    const saved = (localStorage.getItem(GUEST_NAME_STORAGE_KEY) || "").trim();
    if (saved && !/^(guest|guest student|sample student|student|visitor|candidate)$/i.test(saved)) {
      return saved;
    }
  } catch { }
  return "";
}

export function setRememberedGuestName(name: string): string {
  const normalized = normalizeHumanName(name);
  if (!normalized || typeof window === "undefined") return normalized;
  try {
    localStorage.setItem(GUEST_NAME_STORAGE_KEY, normalized);
    const activeEmail = (localStorage.getItem("userEmail") || "").toLowerCase().trim();
    if (!activeEmail || activeEmail === "guest@pathfinder.ai" || activeEmail.startsWith("guest@")) {
      localStorage.setItem("userName", normalized);
      const pfRaw = localStorage.getItem("pathfinder_user");
      if (pfRaw) {
        try {
          const parsed = JSON.parse(pfRaw);
          parsed.username = normalized;
          parsed.guestRememberedName = normalized;
          localStorage.setItem("pathfinder_user", JSON.stringify(parsed));
        } catch { }
      }
      const prevCtx = (window as any).__DAS_PAGE_CONTEXT__ || {};
      (window as any).__DAS_PAGE_CONTEXT__ = {
        ...prevCtx,
        userName: normalized,
        guestName: normalized,
      };
      window.dispatchEvent(
        new CustomEvent("das-update-profile", {
          detail: { field: "fullName", value: normalized, silentToast: true },
        })
      );
      window.dispatchEvent(
        new CustomEvent("das:guest-name-updated", {
          detail: { name: normalized },
        })
      );
    }
  } catch { }
  return normalized;
}

export function clearRememberedGuestName(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(GUEST_NAME_STORAGE_KEY);
  } catch { }
}

export function extractGuestIntroducedName(
  rawText: string,
  awaitingNamePrompt = false
): string | null {
  const text = (rawText || "").trim();
  if (!text) return null;

  const afterGreeting = stripLeadingGreetingPrefix(text, false);
  const explicitPatterns = [
    /\b(?:my\s+name\s+is|i\s+am|i'm|im|this\s+is|myself|it's|its|naa?\s+peru|na\s+name|nenu|mera\s+naam|i\s+said(?:\s+you)?|told\s+you(?:\s+i'm|\s+i\s+am)?|cheppanu(?:\s+kadha)?)\s+([a-zA-Z][a-zA-Z.'-]*(?:\s+[a-zA-Z][a-zA-Z.'-]*)?)/i,
    /\bcall\s+me\s+([a-zA-Z][a-zA-Z.'-]*)\b/i,
  ];
  const greetingNameMatch =
    afterGreeting !== text.replace(/\s+/g, " ")
      ? afterGreeting.match(
          /^(?:i am|i'm|im|my name is|this is|nenu|naa? peru)\s+([a-zA-Z][a-zA-Z.'-]*(?:\s+[a-zA-Z][a-zA-Z.'-]*)?)/i
        )
      : null;

  if (greetingNameMatch && greetingNameMatch[1]) {
    const candidate = normalizeHumanName(greetingNameMatch[1]);
    if (candidate) return candidate;
  }

  for (const rx of explicitPatterns) {
    const m = text.match(rx);
    if (m && m[1]) {
      const candidate = normalizeHumanName(m[1]);
      if (candidate) return candidate;
    }
  }

  if (awaitingNamePrompt) {
    let leadStripped = text.replace(/^(?:hi+|hello+|hey+|hai+|hlo+|namaste|it's|its)\s+/i, "").trim();
    const lastSpaceIdx = leadStripped.lastIndexOf(" ");
    if (lastSpaceIdx !== -1) {
      const lastWord = leadStripped.slice(lastSpaceIdx + 1).toLowerCase();
      if (GUEST_TRAILING_HONORIFICS.has(lastWord)) {
        leadStripped = leadStripped.slice(0, lastSpaceIdx).trimEnd();
      }
    }
    const stripped = trimEdgeChars(leadStripped, TRAILING_PUNCT_CHARS, false, true).trim();
    if (/^[a-zA-Z]{2,20}(?:\s+[a-zA-Z]{2,20})?$/.test(stripped)) {
      const candidate = normalizeHumanName(stripped);
      if (candidate) return candidate;
    }
  }

  return null;
}

export function isPureGuestNameIntroduction(rawText: string, extractedName: string): boolean {
  if (!rawText || !extractedName) return false;
  const cleaned = rawText.toLowerCase();
  if (
    /\b(project|blueprint|small|chinna|code|compile|python|java|resume|ats|jd|cgpa|branch|interview|viva|roadmap|cohort|analytics|open|navigate|scroll|explain|what|how|why|where|which)\b/i.test(
      cleaned
    )
  ) {
    return false;
  }
  return cleaned.split(/\s+/).length <= 9;
}

export function isGuestAccount(email?: string, username?: string): boolean {
  const e = (email || "").toLowerCase().trim();
  const u = (username || "").toLowerCase().trim();
  if (!e) return true;
  if (e === "guest@pathfinder.ai" || e.startsWith("guest@") || e.endsWith("@guest.local")) {
    return true;
  }
  if (u === "guest student" || u === "guest") {
    return true;
  }
  return false;
}

// Extensive female given names / tokens across Indian & international accounts
const FEMALE_NAME_TOKENS = new Set([
  "aanya", "abigail", "aishwarya", "alina", "alisha", "amelia", "ananya",
  "anitha", "anita", "anjali", "ankita", "aparna", "archana", "arpita",
  "aruna", "asha", "ashley", "ava", "ayushi", "bhavana", "bhavani", "bhavya",
  "chandana", "chandrika", "charlotte", "claire", "deepika", "deepthi", "deepti",
  "devi", "disha", "divya", "diya", "durga", "elena", "elizabeth", "emily",
  "emma", "evelyn", "gayatree", "gayathri", "gayatri", "geeta", "geetha",
  "gouri", "gowri", "haarika", "hannah", "harika", "harini", "haritha",
  "hema", "hemalatha", "indira", "indu", "isabella", "isha", "ishita",
  "jahnavi", "janaki", "jaya", "jennifer", "jessica", "jyothi", "jyoti",
  "kajal", "kalpana", "kalyani", "kamala", "kanaka", "karthika", "kaveri",
  "kavita", "kavitha", "kavya", "keerti", "keerthi", "khushi", "kiara",
  "kirti", "komali", "krishnaveni", "kriti", "kritika", "kumari", "lakshmi",
  "lata", "latha", "lauren", "lavanya", "laxmi", "leela", "madhavi",
  "madhuri", "mahalakshmi", "mahek", "malathi", "mamatha", "manasa",
  "manisha", "manjula", "maya", "meena", "meenakshi", "megan", "meghana",
  "meghna", "mehak", "mia", "mounika", "mrudula", "muskaan", "muskan",
  "myra", "nandini", "nandita", "natasha", "navya", "neelima", "neeraja",
  "neha", "nicole", "nikhita", "nikita", "nimisha", "nina", "nirmala",
  "nisha", "nithya", "nitya", "olivia", "padma", "padmavathi", "palak",
  "pallavi", "parul", "parvathi", "parvati", "pavani", "pavitra", "payal",
  "piya", "pooja", "poojitha", "prabhavati", "prachi", "pragathi", "prameela",
  "pranathi", "prasanthi", "prashanthi", "prathyusha", "pratyusha", "pravallika",
  "preethi", "preeti", "prerna", "priya", "priyanka", "puja", "purva",
  "pushpa", "rachana", "rachel", "radha", "radhika", "ragini", "rajani",
  "rajeswari", "rajitha", "ramani", "ramya", "ranjani", "rashi", "rashmi",
  "ratna", "ravali", "rekha", "renuka", "revathi", "revati", "rhea", "richa",
  "ritika", "riya", "rohini", "roja", "roopa", "roshani", "roshni",
  "rukmini", "rupa", "rupali", "sadhana", "sahiti", "sahithi", "sailaja",
  "sakshi", "saloni", "samantha", "samiksha", "sandhya", "sangeeta",
  "sangeetha", "sanika", "sanjana", "sanskriti", "sanya", "sara", "sarada",
  "sarah", "sarala", "saraswati", "sarita", "saritha", "sarojini", "satyavati",
  "saumya", "savita", "savitha", "savithri", "seetha", "shagun", "shailaja",
  "shakuntala", "shalini", "shamili", "shanthi", "shanti", "sharada",
  "sharmila", "sheela", "shilpa", "shivani", "shobha", "shraddha",
  "shravani", "shravanthi", "shreya", "shridevi", "shruti", "shruthi",
  "shubha", "shweta", "shyama", "simran", "sindhu", "sindhura", "sireesha",
  "siri", "sirisha", "sita", "smita", "smitha", "smriti", "sneha",
  "sobhana", "sonal", "sonali", "sonam", "sonia", "soniya", "sophia",
  "soujanya", "soumya", "sowjanya", "sowmya", "spandana", "sravani",
  "sravanthi", "sreeja", "sreelatha", "sreedevi", "sreya", "sridevi",
  "srija", "srilatha", "srishti", "srivalli", "srividya", "sruthi",
  "stephanie", "stuti", "subhadra", "subhashini", "sucheta", "sudha",
  "suguna", "suhasini", "sujata", "sujatha", "sukanya", "sukriti",
  "sulochana", "sumalatha", "sumathi", "sumitra", "sunanda", "sundari",
  "sunita", "sunitha", "supriya", "surekha", "susheela", "sushila", "sushma",
  "swapna", "swarna", "swaroopa", "swathi", "swati", "swetha", "tanisha",
  "tanu", "tanvi", "tanya", "tara", "taruni", "tejaswi", "tejaswini",
  "trisha", "trupti", "tulasi", "uma", "urmila", "urvashi", "usha",
  "vaidehi", "vaishnavi", "valli", "vandana", "vani", "vanita", "vanitha",
  "varalakshmi", "varnika", "varsha", "vasanta", "vasantha", "vasavi",
  "vasudha", "vasundhara", "vedavati", "veena", "vennela", "vibha", "vidhi",
  "vidya", "vijaya", "vijayalakshmi", "vimala", "vineela", "vinita",
  "vinitha", "vishala", "yamini", "yashoda", "yogita", "zoya",
]);

const FEMALE_EMAIL_SUBSTRINGS = [
  "priyanka", "gayatri", "gayathri", "lakshmi", "divya", "kavya", "navya",
  "bhavya", "ramya", "sowmya", "soumya", "swathi", "sneha", "pooja",
  "anitha", "sunitha", "kavitha", "geetha", "radha", "rekha", "keerthi",
  "sruthi", "shruti", "swetha", "meghana", "harika", "tejaswi", "vaishnavi",
  "anjali", "aishwarya", "bhavani", "deepika", "janaki", "jyothi", "kalpana",
  "kalyani", "lavanya", "madhavi", "mamatha", "manasa", "meenakshi",
  "mounika", "nandini", "padma", "pallavi", "pavani", "pragathi",
  "prathyusha", "pravallika", "preethi", "rajitha", "renuka", "revathi",
  "rohini", "sandhya", "sangeetha", "sanjana", "shailaja", "shalini",
  "shilpa", "shivani", "shravani", "shreya", "sindhu", "sireesha", "sirisha",
  "sowjanya", "sravani", "sravanthi", "sreeja", "srivalli", "srividya",
  "sujatha", "supriya", "swapna", "tanvi", "trisha", "vaidehi", "vandana",
  "vanitha", "varsha", "vasavi", "vennela", "vijaya", "yamini", "madam", "girl",
];

function getOverrideMap(): Record<string, HonorificTitle> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem("das_honorific_override_map");
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function isOwnerAccount(email?: string, username?: string): boolean {
  const e = (email || "").toLowerCase().trim();
  const u = (username || "").toLowerCase().replace(/\s+/g, " ").trim();

  // 1. Direct verified Gmail or GitHub noreply/handle email
  if (OWNER_EMAILS.includes(e)) return true;
  if (e && (e.startsWith("dileepbommali16@") || e.startsWith("dileepbommali16-ops@") || e.includes("dileepbommali16"))) {
    return true;
  }

  // 2. Never escalate guest sessions or clearly female accounts
  if (isGuestAccount(e, u)) return false;
  if (e && isFemaleAccount(e, u)) return false;

  // 3. Verified GitHub handle or Dileep's full name on a non-guest account
  if (
    u === OWNER_GITHUB_HANDLE ||
    u === "dileepbommali16" ||
    u === "dileep bommali" ||
    u === "bommali dileep" ||
    u === "dileep das" ||
    u.includes("dileepbommali16")
  ) {
    return true;
  }
  // Standalone "dileep" name when no conflicting non-Dileep email is attached
  if (u === "dileep" && (!e || e.includes("dileep") || e.endsWith("@github.local") || e.endsWith("@users.noreply.github.com"))) {
    return true;
  }
  return false;
}

export function isFemaleAccount(email?: string, username?: string): boolean {
  const e = (email || "").toLowerCase().trim();
  const u = (username || "").toLowerCase().trim();
  const localPart = (e.split("@")[0] || "").replace(/[0-9]+/g, " ");

  if (/\b(ms|mrs|miss|smt|kumari|madam|mam|ma'am|female)\b/.test(`${u} ${e}`)) {
    return true;
  }

  const nameTokens = `${u} ${localPart}`.split(/[\s._+-]+/).filter(Boolean);
  for (const tok of nameTokens) {
    if (FEMALE_NAME_TOKENS.has(tok)) return true;
  }

  // Handle concatenated local parts like "priyankabommali12"
  const rawLocal = (e.split("@")[0] || "").toLowerCase();
  if (FEMALE_EMAIL_SUBSTRINGS.some((sub) => rawLocal.includes(sub))) {
    return true;
  }
  return false;
}

export function inferHonorific(
  email?: string,
  username?: string,
  explicitPref?: string
): HonorificTitle {
  if (isOwnerAccount(email, username)) return "Boss";
  if (isGuestAccount(email, username)) return "Guest";
  if (explicitPref) {
    const norm = explicitPref.toLowerCase().trim();
    if (norm === "madam" || norm === "mam" || norm === "ma'am") return "Madam";
    if (norm === "sir") return "Sir";
  }
  if (isFemaleAccount(email, username)) return "Madam";
  return "Sir";
}

export function toHonorificKey(title: HonorificTitle | string): HonorificKey {
  const lower = (title || "").toLowerCase().trim();
  if (lower === "boss") return "boss";
  if (lower === "madam" || lower === "mam" || lower === "ma'am") return "madam";
  if (lower === "sir") return "sir";
  return "guest";
}

export function getUserRole(email?: string, username?: string): HonorificTitle {
  const storedPathfinder =
    typeof window !== "undefined" ? localStorage.getItem("pathfinder_user") || "" : "";
  let parsedPf: { email?: string; username?: string; name?: string } | null = null;
  if (storedPathfinder) {
    try {
      parsedPf = JSON.parse(storedPathfinder);
    } catch { }
  }

  const effectiveEmail =
    email ??
    ((typeof window !== "undefined" ? localStorage.getItem("userEmail") : "") ||
      parsedPf?.email ||
      "");
  const effectiveName =
    username ??
    ((typeof window !== "undefined" ? localStorage.getItem("userName") : "") ||
      parsedPf?.username ||
      parsedPf?.name ||
      "");

  if (isOwnerAccount(effectiveEmail, effectiveName)) return "Boss";
  if (isGuestAccount(effectiveEmail, effectiveName)) return "Guest";

  if (typeof window !== "undefined") {
    const urlParams = new URLSearchParams(window.location.search);
    const urlMode = (urlParams.get("mode") || urlParams.get("role") || "").toLowerCase().trim();
    if (urlMode === "madam") return "Madam";
    if (urlMode === "sir") return "Sir";

    const key = (effectiveEmail || effectiveName || "").toLowerCase().trim();
    const overrideMap = getOverrideMap();
    if (key && overrideMap[key]) {
      if (overrideMap[key] === "Madam" || overrideMap[key] === "Sir") {
        return overrideMap[key];
      }
    }
  }

  return inferHonorific(effectiveEmail, effectiveName);
}

export function getHonorificKey(email?: string, username?: string): HonorificKey {
  return toHonorificKey(getUserRole(email, username));
}

export function setHonorificPreference(role: HonorificTitle | "Auto", email?: string): HonorificTitle {
  if (typeof window === "undefined") {
    return role === "Auto" ? "Guest" : role;
  }

  const activeEmail = email || localStorage.getItem("userEmail") || "";
  const activeName = localStorage.getItem("userName") || "";
  const ownerVerified = isOwnerAccount(activeEmail, activeName);
  const guestVerified = isGuestAccount(activeEmail, activeName);
  const key = (activeEmail || activeName || "").toLowerCase().trim();
  const overrideMap = getOverrideMap();

  let resolved: HonorificTitle;
  if (ownerVerified) {
    resolved = "Boss";
  } else if (guestVerified) {
    resolved = "Guest";
    if (key) {
      delete overrideMap[key];
      try {
        localStorage.setItem("das_honorific_override_map", JSON.stringify(overrideMap));
      } catch { }
    }
  } else if (role === "Auto") {
    if (key) {
      delete overrideMap[key];
      try {
        localStorage.setItem("das_honorific_override_map", JSON.stringify(overrideMap));
      } catch { }
    }
    resolved = inferHonorific(activeEmail, activeName);
  } else if (role === "Boss" || role === "Guest") {
    // Non-owner signed-in accounts can never escalate to Boss
    resolved = inferHonorific(activeEmail, activeName);
  } else {
    resolved = role;
    if (key) {
      overrideMap[key] = resolved;
      try {
        localStorage.setItem("das_honorific_override_map", JSON.stringify(overrideMap));
      } catch { }
    }
  }

  localStorage.setItem("userRole", resolved);
  localStorage.setItem("isOwner", resolved === "Boss" ? "true" : "false");
  localStorage.setItem("das_mode", resolved.toUpperCase());
  localStorage.setItem("das_honorific_override", resolved);

  window.dispatchEvent(
    new CustomEvent("das:honorific-change", {
      detail: { role: resolved, pref: role, honorificKey: toHonorificKey(resolved), email: activeEmail, username: activeName },
    })
  );
  window.dispatchEvent(
    new CustomEvent("das-honorific-changed", {
      detail: { role: resolved, pref: role, honorificKey: toHonorificKey(resolved), email: activeEmail, username: activeName },
    })
  );
  return resolved;
}

export function handleAuthLoginDetected(
  email?: string,
  username?: string,
  explicitPref?: string
): HonorificTitle {
  const effectiveEmail = (email || "").trim();
  const effectiveName = (username || "").trim();
  const prevEmail =
    typeof window !== "undefined" ? (localStorage.getItem("userEmail") || "").trim().toLowerCase() : "";
  const accountChanged = Boolean(effectiveEmail && prevEmail && prevEmail !== effectiveEmail.toLowerCase());
  const ownerVerified = isOwnerAccount(effectiveEmail, effectiveName);
  const guestVerified = isGuestAccount(effectiveEmail, effectiveName);

  if (typeof window !== "undefined" && (accountChanged || guestVerified)) {
    localStorage.removeItem("das_honorific_override");
    localStorage.removeItem("das_mode");
    localStorage.removeItem("isOwner");
    localStorage.removeItem("userRole");
    if (accountChanged && !guestVerified) {
      clearRememberedGuestName();
    }
    if (guestVerified) {
      const overrideMap = getOverrideMap();
      delete overrideMap["guest@pathfinder.ai"];
      delete overrideMap["guest student"];
      try {
        localStorage.setItem("das_honorific_override_map", JSON.stringify(overrideMap));
      } catch { }
    }
  }

  const key = (effectiveEmail || effectiveName).toLowerCase().trim();
  const overrideMap = getOverrideMap();
  const savedPerAccount = key && !explicitPref && !guestVerified ? overrideMap[key] : undefined;
  const safeSaved =
    savedPerAccount && (savedPerAccount === "Madam" || savedPerAccount === "Sir")
      ? savedPerAccount
      : undefined;
  const requestedExplicit =
    !ownerVerified && !guestVerified && explicitPref && explicitPref !== "Auto"
      ? inferHonorific(effectiveEmail, effectiveName, explicitPref)
      : undefined;
  const safeExplicit =
    requestedExplicit && (requestedExplicit === "Madam" || requestedExplicit === "Sir")
      ? requestedExplicit
      : undefined;

  const role: HonorificTitle = ownerVerified
    ? "Boss"
    : guestVerified
      ? "Guest"
      : safeExplicit || safeSaved || inferHonorific(effectiveEmail, effectiveName);

  const rememberedGuest = guestVerified ? getRememberedGuestName() : "";
  const resolvedDisplayName = rememberedGuest || effectiveName;

  if (typeof window !== "undefined") {
    if (effectiveEmail) localStorage.setItem("userEmail", effectiveEmail);
    else localStorage.removeItem("userEmail");
    if (resolvedDisplayName) localStorage.setItem("userName", resolvedDisplayName);
    localStorage.setItem("userRole", role);
    localStorage.setItem("isOwner", role === "Boss" ? "true" : "false");
    localStorage.setItem("das_mode", role.toUpperCase());
    localStorage.setItem("das_honorific_override", role);

    if (safeExplicit && key) {
      overrideMap[key] = role;
      try {
        localStorage.setItem("das_honorific_override_map", JSON.stringify(overrideMap));
      } catch { }
    }

    window.dispatchEvent(
      new CustomEvent("das:honorific-change", {
        detail: { role, honorificKey: toHonorificKey(role), email: effectiveEmail, username: resolvedDisplayName },
      })
    );
  }

  return role;
}

export function initAuthMode(): HonorificTitle {
  if (typeof window === "undefined") return "Guest";

  const storedEmail = (localStorage.getItem("userEmail") || "").trim();
  const storedName = (localStorage.getItem("userName") || "").trim();
  const pathfinderUserRaw = localStorage.getItem("pathfinder_user");
  let parsedUser: { email?: string; username?: string; name?: string } | null = null;
  if (pathfinderUserRaw) {
    try {
      parsedUser = JSON.parse(pathfinderUserRaw);
    } catch { }
  }

  const email = storedEmail || (parsedUser?.email || "").trim();
  const username = storedName || (parsedUser?.username || parsedUser?.name || "").trim();

  if (email || username) {
    return handleAuthLoginDetected(email, username);
  }

  localStorage.setItem("userRole", "Guest");
  localStorage.setItem("isOwner", "false");
  localStorage.setItem("das_mode", "GUEST");
  localStorage.setItem("das_honorific_override", "Guest");
  return "Guest";
}

const DEVICE_KEY_STORAGE = "pathfinder_device_key";

/**
 * Random secret kept only in this browser. Email login has no password, so the backend ties a
 * returning student's saved profile to email + this key: the same email typed on another device
 * starts a fresh, empty profile instead of opening someone else's. Never cleared on logout.
 */
export function getDeviceKey(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY_STORAGE);
    if (existing && /^[A-Za-z0-9_-]{16,128}$/.test(existing)) return existing;
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(DEVICE_KEY_STORAGE, key);
    return key;
  } catch {
    return "";
  }
}
