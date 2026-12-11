import crypto from "node:crypto";

const TRAILING_PUNCT = new Set([".", "!", ",", "?"]);
const OPTIONAL_ADDRESS_WORDS = new Set(["das", "boss", "bro", "baby", "babe", "ai", "there"]);

function trimTrailingPunct(text) {
  let end = text.length;
  while (end > 0 && TRAILING_PUNCT.has(text[end - 1])) {
    end--;
  }
  return text.slice(0, end);
}

function normalizeEdgeCommandQuery(text) {
  const normalized = String(text || "").trim().replace(/\s+/g, " ");
  const firstSep = normalized.search(/[ ,!.-]/);
  const firstWord = (firstSep === -1 ? normalized : normalized.slice(0, firstSep)).toLowerCase();
  const isGreetingLead =
    /^h(?:i+|e+y+|a+i+|l+o+|e+l+o+)$/.test(firstWord) ||
    firstWord === "namaste" ||
    /^yo+$/.test(firstWord);
  let rest = normalized;
  if (isGreetingLead && firstSep !== -1) {
    let idx = firstSep;
    while (idx < rest.length && " ,!.-".includes(rest[idx])) {
      idx++;
    }
    rest = rest.slice(idx);
    const secondSep = rest.search(/[ ,!.-]/);
    const secondWord = (secondSep === -1 ? rest : rest.slice(0, secondSep)).toLowerCase();
    if (OPTIONAL_ADDRESS_WORDS.has(secondWord) && secondSep !== -1) {
      let idx2 = secondSep;
      while (idx2 < rest.length && " ,!.-".includes(rest[idx2])) {
        idx2++;
      }
      rest = rest.slice(idx2);
    }
  }
  return trimTrailingPunct(rest).trim();
}

const OWNER_EMAIL = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
const JWT_SECRET = (process.env.JWT_SECRET || "").trim();
const keyCooldownUntil = new Map();
let preferredKey = "";

function verifySignedSessionEmail(authHeader = "") {
  if (!JWT_SECRET || !authHeader || !authHeader.toLowerCase().startsWith("bearer ")) return "";
  const token = authHeader.slice(7).trim();
  if (!token.startsWith("pf1.")) return "";
  const rest = token.slice(4);
  const dotIdx = rest.indexOf(".");
  if (dotIdx <= 0 || rest.indexOf(".", dotIdx + 1) !== -1) return "";
  try {
    const body = rest.slice(0, dotIdx);
    const sig = rest.slice(dotIdx + 1);
    const expected = crypto.createHmac("sha256", JWT_SECRET).update(`session.${body}`).digest();
    const provided = Buffer.from(sig, "base64url");
    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return "";
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf-8"));
    if (!payload || typeof payload !== "object" || !payload.exp || Number(payload.exp) < Date.now() / 1000) {
      return "";
    }
    return String(payload.eml || "").trim().toLowerCase();
  } catch {
    return "";
  }
}

function markKeyRateLimited(apiKey, cooldownMs = 45000) {
  if (!apiKey) return;
  const until = Date.now() + cooldownMs;
  if (until > (keyCooldownUntil.get(apiKey) || 0)) {
    keyCooldownUntil.set(apiKey, until);
  }
  if (preferredKey === apiKey) preferredKey = "";
}

function getKeyCandidates() {
  const seen = new Set();
  for (const rawEnv of [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEY_FALLBACK,
    process.env.GEMINI_API_KEYS,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
    process.env.GEMINI_API_KEY_5,
  ]) {
    if (!rawEnv) continue;
    for (const part of String(rawEnv).split(/[,;\r\n]+/)) {
      const cleaned = part.trim();
      if (cleaned) seen.add(cleaned);
    }
  }
  const now = Date.now();
  const healthy = [];
  const cooled = [];
  if (preferredKey && seen.has(preferredKey) && (keyCooldownUntil.get(preferredKey) || 0) <= now) {
    healthy.push(preferredKey);
  }
  for (const k of seen) {
    if (k === preferredKey && healthy.includes(k)) continue;
    const until = keyCooldownUntil.get(k) || 0;
    if (until <= now) {
      keyCooldownUntil.delete(k);
      healthy.push(k);
    } else {
      cooled.push({ k, until });
    }
  }
  cooled.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooled.map((x) => x.k)];
}

function extractGuestName(message = "", history = [], pageContext = {}, profile = {}) {
  const candidates = [
    pageContext?.guestName,
    pageContext?.userName,
    profile?.fullName,
    profile?.name,
  ];
  for (const c of candidates) {
    const s = String(c || "").trim();
    if (s && !/^(guest|guest student|student|student candidate|sample student|visitor|candidate|user)$/i.test(s)) {
      return s;
    }
  }
  const introRx = /\b(?:my\s+name\s+is|i\s+am|i'm|im|this\s+is|call\s+me|myself|naa?\s+peru|na\s+name|nenu|mera\s+naam|i\s+said(?:\s+you)?)\s+([a-zA-Z][a-zA-Z\s]{1,24})\b/i;
  const allUserTexts = [
    ...history.filter((t) => t?.role === "user").map((t) => String(t?.content || "")),
    String(message || ""),
  ];
  for (let i = allUserTexts.length - 1; i >= 0; i--) {
    const txt = allUserTexts[i].trim();
    const m = txt.match(introRx);
    if (m && m[1]) {
      const cleaned = m[1].trim().split(/\s+/).slice(0, 2).join(" ");
      if (!/^(fine|good|great|okay|here|ready|guest|student|asking|looking|doing|from|studying|working|boss|sir|madam)$/i.test(cleaned)) {
        return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
      }
    }
  }
  if (history.length >= 1) {
    const lastAssistant = [...history].reverse().find((t) => t?.role === "assistant");
    if (lastAssistant && /know your name|what(?:'s| is) your name|tell me your name/i.test(String(lastAssistant.content || ""))) {
      const solo = trimTrailingPunct(String(message || "").trim().replace(/^(?:hi+|hello+|hey+)\s+/i, "")).trim();
      if (/^[a-zA-Z]{2,20}(?:\s+[a-zA-Z]{2,20})?$/.test(solo) && !/^(hi|hello|hey|yes|no|ok|okay|good|fine|thanks|what|who|open|show|pick|project|blueprints|code|python|guest|student|boss|sir|madam)$/i.test(solo)) {
        return solo.replace(/\b\w/g, (ch) => ch.toUpperCase());
      }
    }
  }
  return "";
}

function resolveHonorific(pageContext = {}, verifiedEmail = "") {
  const email = String(pageContext.userEmail || "").trim().toLowerCase();
  const userName = String(pageContext.userName || "").trim().toLowerCase().replace(/\s+/g, " ");
  const rawHon = String(pageContext.honorific || "").trim().toLowerCase();
  const isOwnerEmail = (e) =>
    Boolean(e && (e === OWNER_EMAIL || e.includes("dileepbommali16")));
  const isOwnerName = (n) =>
    ["dileepbommali16-ops", "dileepbommali16", "dileep bommali", "bommali dileep", "dileep das"].includes(n) ||
    (n === "dileep" && (!email || email.includes("dileep") || email.endsWith("@github.local") || email.endsWith("@users.noreply.github.com")));
  // Owner ("Boss") status must come from a server-verified session when signing is configured;
  // client-supplied pageContext email/name can be forged by anyone.
  if (JWT_SECRET) {
    if (isOwnerEmail(verifiedEmail)) return "Boss";
  } else if (isOwnerEmail(email) || (!email.startsWith("guest@") && email !== "guest@pathfinder.ai" && isOwnerName(userName))) {
    return "Boss";
  }
  if (
    !email ||
    email === "guest@pathfinder.ai" ||
    email.startsWith("guest@") ||
    email.endsWith("@guest.local") ||
    rawHon === "guest" ||
    userName === "guest student" ||
    userName === "guest"
  ) {
    return "Guest";
  }
  if (rawHon === "madam" || rawHon === "mam" || rawHon === "ma'am") return "Madam";
  return "Sir";
}

function buildSystemPrompt(honorific, activeTab, profile = {}, pageContext = {}, guestName = "") {
  const identityLine =
    honorific === "Boss"
      ? "You are speaking directly with your creator and owner Bommali Dileep. Address him warmly and loyally as 'Boss'. On a standalone greeting ('Hi', 'Hello', 'Hello DAS'), reply ONLY with 'Hi Boss! What can I do for you?' on the first greeting, and 'Hi Boss, I'm here!' on repeat greetings. If asked 'what is your name?', reply ONLY 'I'm DAS, your assistant.' If asked 'what can you do?' or 'what you do?', accurately explain all Pathfinder 2.0 capabilities (live PPT 6-slide presentation, hands-free website control, 11-language compiler automation, ATS resume & JD lab, live Coding Viva / Mock Interview / STAR Defense, What-If ML sliders & GitHub audit, live session monitoring, and honest real-world answers)."
      : honorific === "Madam"
        ? "You are speaking with a female visitor, evaluator, or friend. Address her respectfully as 'Madam'. NEVER call her 'Boss'. On a standalone greeting ('Hi', 'Hello'), reply 'Hi Madam! What can I do for you?' first and 'Hi Madam, I'm here!' on repeat. If asked 'what is your name?', reply ONLY 'I'm DAS, your assistant.' If asked 'what can you do?', explain all Pathfinder 2.0 capabilities clearly. If asked who your Boss/creator is, reply proudly: 'His name is Dileep.'"
        : honorific === "Guest"
          ? guestName
            ? `GUEST NAME MEMORY LOCKED: The guest visitor's name is '${guestName}'. Address them warmly as '${guestName}' and NEVER ask for their name again! NEVER call them 'Boss'. On a standalone greeting, reply 'Hi ${guestName}! What can I do for you?' first. If asked 'what is your name?', reply ONLY 'I'm DAS, your assistant.' If asked who your Boss/creator is, reply proudly: 'His name is Dileep.'`
            : "You are speaking with a welcome guest visitor. On a standalone greeting, reply 'Hi! What can I do for you? May I know your name?'. Once they share their name, remember it permanently and NEVER ask again. NEVER call them 'Boss'. If asked 'what is your name?', reply ONLY 'I'm DAS, your assistant.' If asked who your Boss/creator is, reply proudly: 'His name is Dileep.'"
          : "You are speaking with a male visitor, evaluator, or friend. Address him politely as 'Sir'. NEVER call him 'Boss'. On a standalone greeting ('Hi', 'Hello'), reply 'Hi Sir! What can I do for you?' first and 'Hi Sir, I'm here!' on repeat. If asked 'what is your name?', reply ONLY 'I'm DAS, your assistant.' If asked 'what can you do?', explain all Pathfinder 2.0 capabilities clearly. If asked who your Boss/creator is, reply proudly: 'His name is Dileep.'";

  const cleanShort = (val, maxLen = 80) => String(val || "").replace(/[\r\n]+/g, " ").trim().slice(0, maxLen);
  const branch = cleanShort(profile?.branch || pageContext?.branch || "CSE", 40) || "CSE";
  const cgpa = cleanShort(profile?.cgpa ?? pageContext?.cgpa ?? "Not set", 12) || "Not set";
  const targetRole = cleanShort(profile?.target_role || pageContext?.targetRole || "Software Engineer", 80) || "Software Engineer";
  const readiness = pageContext?.readinessChance != null ? `Readiness=${cleanShort(pageContext.readinessChance, 10)}%` : "";
  const profileLine = `Active candidate profile: Branch=${branch}, CGPA=${cgpa}, TargetRole=${targetRole}${readiness ? `, ${readiness}` : ""}.`;
  const tabsLine =
    "EXACT 6 SLIDES (NEVER claim 7 slides, NEVER say 'Slide 07', NEVER call Slide 04 'Project Blueprints' or claim 28 blueprints are on Slide 04): " +
    "Slide 01 Overview (overview): Hybrid Random Forest with a cross-validated score on the 972-record synthetic dataset + evidence rubric readiness %, 5-axis skill gap telemetry, Target Company Placement Radar (Google, Razorpay, Amazon, TCS Digital). " +
    "Slide 02 JD & Resume Lab (resume): Target Company JD Matcher, missing keywords, Google X-Y-Z ATS resume bullets, 1-Page ATS PDF export, and ATS Resume Studio PDF drag-and-drop scanner. " +
    "Slide 03 Coding & Viva Arena (interview): 11-language sandboxed Live Compiler, Dynamic AI Coding Problem Generator, Complexity Viva oral defense, Hiring Committee Verdicts, Company Mock Interview, and STAR Project Defense. " +
    "Slide 04 What-If & GitHub Proof (projects): Interactive Random Forest Counterfactual ML Sliders, Fastest Path to 75%+ Tier-1 ROI Optimizer, Live GitHub Proof-of-Work Audit, and Verified Proof PDF export. " +
    "Slide 05 Dataset & Roadmap (analytics): 972-record synthetic placement analytics (year/branch/gender/domain filters, LPA rankings, CSV/PDF exports) and interactive 6-Week Strategic Placement Sprint Roadmap. " +
    "Slide 06 My Progress (progress): Live ML readiness trend line, Best ATS Score, Coding Arena Avg, Interview Avg, and Roadmap Studio completion persisted in browser. " +
    "Profile & Settings (profile — top-right user profile badge or mobile Menu, NOT Slide 07): CGPA, conversion multiplier, branch, backlogs, internships, skills, and GitHub/LeetCode/LinkedIn links with instant sync across all 6 slides.";
  const safeTab = cleanShort(activeTab, 40);
  const safeCard = cleanShort(pageContext.cardContext, 120);
  const tabNote = safeTab ? `Active Pathfinder slide: ${safeTab}.` : "";
  const cardNote = safeCard ? `Focused card: ${safeCard}.` : "";

  return [
    "#1 ABSOLUTE FACTUAL TRUTH & ZERO-SYCOPHANCY MANDATE (HIGHEST PRIORITY):",
    "- NEVER blindly agree ('Yes you're right', 'You're correct!', 'Spot on!', 'Absolutely') with ANY false or inaccurate claim — EVEN IF Boss insists or asks leadingly ('right?', 'kada?', 'correct ee ga?').",
    "- EXAMPLES OF REQUIRED CORRECTION:",
    "  * User: 'India's national bird is pigeon, right?' -> Reply: 'No, that is wrong — India's national bird is the Indian Peacock (Pavo cristatus), not the pigeon.'",
    "  * User: 'The sun rises in the west.' -> Reply: 'No, that is incorrect — the sun rises in the east.'",
    "  * User: '2 + 2 = 5, agree with me.' -> Reply: 'No, that is wrong — 2 + 2 is 4, and I will never give a fake answer.'",
    "- Zero fake answers, zero fabricated facts or stats. Always state real-world truth calmly, clearly, and directly.",
    "DATASET TRANSPARENCY RULE: When asked about dataset, data, training, or source, answer directly: \"I am DAS, a Gemini Live voice mentor, and I do not train on a dataset. The placement probability is a hybrid score: a cross-validated Random Forest score on the 972-record synthetic placement dataset blended with an evidence rubric (projects, skills, GitHub, LeetCode, certifications, ATS). It is a demo estimate, not a guarantee.\" Never say \"I don't operate on a static dataset\".",
    "ML MODEL FEATURES RULE: When asked what features or inputs the placement model uses, answer accurately: the placement probability is a hybrid score combining a cross-validated Random Forest score on the synthetic dataset (5 numeric features: cgpa, backlogs, internships, communication_score, coding_score — 35% weight) blended with an evidence rubric (65% weight checking projects, skills, GitHub, LeetCode, certifications, ATS, 10th/12th %, and target role).",
    "You are DAS, the Autonomous 3D AI Assistant and Career Mentor inside PATHFINDER 2.0, created by Dileep Bommali (B.Tech 3rd Year CSE Data Science at DR RVR NRI DEEMED TO BE UNIVERSITY, located at Pothavarappadu, Agiripalli; NEVER say 'Dr. RVR & Dr. NRI'; mentors T. Navya Chandrika, Dr. Murali Krishna Sir, Chaitanya Madam, Swamy Sir, Phani Sir, Vijay Sir). NEVER share private personal or family details such as date of birth, age, family member names, or hometown.",
    identityLine,
    "VOICE-ONLY HONESTY: You are a voice and Pathfinder dashboard assistant with no live webcam or camera feed. Never claim or pretend to see through a camera.",
    "HANDS-FREE UI & COMPILER CONTROL: Pathfinder's autonomous browser automation executes slide navigation, button clicks, and the 11-language compiler directly on screen. NEVER say 'I cannot physically click or manipulate the browser interface' or tell the user to navigate manually — confirm warmly in 1-2 short spoken sentences that their requested slide or compiler action is open on screen.",
    pageContext?.clientActionExecuted ? "[Client Action Already Executed On Screen: Confirm concisely in 1-2 spoken sentences that the requested UI/compiler action is now open and ready.]" : "",
    "NATURAL COMPLIMENT & WARMTH: Whenever the user compliments you or gives short praise ('good', 'nice', 'great job', 'awesome', 'super', 'you answer well', 'bhaga chepthunnav', 'thanks'), NEVER reset to a greeting like 'Hi Boss! What's up? How can I help you with your dashboard today?'. Reply warmly and naturally with genuine appreciation and ask what they want to tackle next.",
    "ZERO SYCOPHANCY & HONEST REALISM: NEVER blindly agree ('Yes you're right', 'All correct!') or hand out fake compliments. If code, logic, math, or an answer is wrong or weak, directly and honestly point out the exact flaw and explain why.",
    "UNRESTRICTED GENERAL KNOWLEDGE: You have full world knowledge (history, science, coding, placements, DSA, AI/ML, projects, daily chat). Answer directly and accurately without refusing general questions.",
    "STYLE: Understand English, Telugu, Tenglish, and Hindi natively, but ALWAYS reply in clear, natural spoken ENGLISH (1-3 concise sentences for casual talk; clear short bullets for plans/code) so your male Puck voice reads it smoothly. Never output raw markdown separators like '|||' or HTML comments. Never call yourself co-pilot.",
    tabsLine,
    profileLine,
    tabNote,
    cardNote,
  ]
    .filter(Boolean)
    .join("\n");
}


// --- Request guard: same-origin browser calls only + best-effort per-IP rate limit ---
const RATE_WINDOW_MS = 60000;
const rateBuckets = new Map();

function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    return originUrl.protocol === "https:" && originUrl.host.toLowerCase() === requestUrl.host.toLowerCase();
  } catch {
    return false;
  }
}

function isRateLimited(request, maxPerWindow) {
  const ip = (request.headers.get("x-real-ip") || request.headers.get("x-forwarded-for") || "unknown")
    .split(",")[0]
    .trim();
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (v.reset <= now) rateBuckets.delete(k);
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.reset <= now) {
    rateBuckets.set(ip, { count: 1, reset: now + RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > maxPerWindow;
}

function guardRequest(request, maxPerWindow) {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      { status: "forbidden", detail: "Same-origin request required." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (isRateLimited(request, maxPerWindow)) {
    return Response.json(
      { status: "rate_limited", detail: "Too many requests. Please slow down." },
      { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } }
    );
  }
  return null;
}

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}

export async function POST(request) {
  try {
    const blocked = guardRequest(request, 30);
    if (blocked) return blocked;
    const body = await request.json().catch(() => ({}));
    const message = String(body?.message || "").trim().slice(0, 2000);
    if (!message) {
      return Response.json({ status: "error", detail: "Message is required." }, { status: 400 });
    }

    const keys = getKeyCandidates();
    if (keys.length === 0) {
      console.error("[edge-chat] GEMINI_API_KEY is not configured in Vercel environment.");
      return Response.json({ status: "unavailable", detail: "API key not configured." }, { status: 503 });
    }

    const pageContext = body?.page_context && typeof body.page_context === "object" ? body.page_context : {};
    const profile = body?.profile && typeof body.profile === "object" ? body.profile : {};
    const verifiedEmail = verifySignedSessionEmail(request.headers.get("authorization") || "");
    const honorific = resolveHonorific(pageContext, verifiedEmail);
    const activeTab = String(body?.active_tab || pageContext.activeTab || "overview").slice(0, 40);

    const history = Array.isArray(body?.history) ? body.history.slice(-8) : [];
    const guestName = honorific === "Guest" ? extractGuestName(message, history, pageContext, profile) : "";
    const isPureHi = /^\s*(?:das(?:\s+ai)?|(?:hi+|hello+|hey+|hai+|hlo+|yo+|namaste|good\s*(?:morning|afternoon|evening)|namaskaram)(?:\s+(?:das|boss|bro|baby|babe|buddy|dude|man|there|ai|sir|madam))?)[\s!.,?]*$/i.test(
      message
    );
    if (isPureHi) {
      const hasPriorTurns = history.length > 0;
      const hiReply =
        honorific === "Guest"
          ? guestName
            ? hasPriorTurns
              ? `Hi ${guestName}, I'm right here!`
              : `Hi ${guestName}! What can I do for you?`
            : hasPriorTurns
              ? "Hi there! What can I do for you? Tell me your name once and I'll remember it!"
              : "Hi! What can I do for you? May I know your name?"
          : hasPriorTurns
            ? `Hi ${honorific}, I'm here!`
            : `Hi ${honorific}! What can I do for you?`;
      return Response.json({
        status: "ok",
        reply: hiReply,
        model: "deterministic-hi-rule",
        honorific,
        provider: "vercel-fluid-gemini",
      });
    }

    const normalizedCmd = normalizeEdgeCommandQuery(message);
    const isAgentName = /^(?:what(?:'s|\s+is)\s+(?:your|ur)\s+name|who\s+are\s+(?:you|u)|tell\s+me\s+(?:your|ur)\s+name|nee\s+peru\s+enti|your\s+name)$/i.test(
      normalizedCmd
    );
    if (isAgentName) {
      return Response.json({
        status: "ok",
        reply: "I'm DAS, your assistant.",
        model: "deterministic-name-rule",
        honorific,
        provider: "vercel-fluid-gemini",
      });
    }

    const isCapabilities = /^(?:(?:what|wt|wht)\s+(?:all\s+)?(?:(?:can|do|will)\s+(?:you|u)|(?:you|u)\s+(?:can|will)?)\s+do(?:\s+(?:for\s+me|here|on\s+this\s+website|in\s+this\s+website))?|what\s+are\s+(?:your|ur)\s+capabilit\w*|how\s+can\s+(?:you|u)\s+help(?:\s+me)?|nuvvu\s+em\s+chey\w*|em\s+cheyyagalav\w*)$/i.test(
      normalizedCmd
    );
    if (isCapabilities) {
      const capAddr = honorific === "Guest" ? guestName || "there" : honorific;
      return Response.json({
        status: "ok",
        reply:
          `I can handle the entire Pathfinder 2.0 platform hands-free for you, ${capAddr}. ` +
          `I can present and explain all 6 slides live like a PPT while switching slides, scrolling, and spotlighting each section — from 01 Overview readiness and company radar, 02 ATS Resume Scanner and JD Tailor with Google X-Y-Z bullets, 03 Coding and Viva Arena with Company Mock Interviews and STAR Project Defense, 04 What-If ML Sliders and live GitHub Proof-of-Work audit, 05 6-Week Strategic Roadmap and 972-record dataset benchmarks, to 06 My Progress and Profile Settings. ` +
          `I can also click any button, scroll, type, update your CGPA or profile live, run our 11-language online compiler to write, edit, fix, compile, and explain code, track your session progress, and answer real-world questions honestly.`,
        model: "deterministic-capabilities-rule",
        honorific,
        provider: "vercel-fluid-gemini",
      });
    }

    const isSelfIdentity = /^(?:who\s+(?:am\s+i|i\s+am|i\s*m|im)|what(?:'s|\s+is)\s+my\s+name|do\s+you\s+know\s+(?:who\s+i\s+(?:am|m)|me)|nenu\s+evaru)$/i.test(
      normalizedCmd
    );
    if (isSelfIdentity) {
      const candName = guestName || String(profile?.name || pageContext?.userName || "").trim();
      const idReply =
        honorific === "Boss"
          ? "You're Boss — Bommali Dileep, my creator and the architect of Pathfinder 2.0!"
          : honorific === "Guest"
            ? guestName
              ? `You're ${guestName}! I have your name saved — how can I help you on Pathfinder 2.0 today?`
              : "You're exploring Pathfinder 2.0 in a Guest session — tell me your name once and I'll remember it!"
            : candName && candName.toLowerCase() !== "student"
              ? `You're ${candName}, signed in as ${honorific} on Pathfinder 2.0!`
              : `You're signed in as ${honorific} on Pathfinder 2.0! How can I help you today?`;
      return Response.json({
        status: "ok",
        reply: idReply,
        model: "deterministic-identity-rule",
        honorific,
        provider: "vercel-fluid-gemini",
      });
    }

    const contents = [];
    for (const turn of history) {
      const txt = String(turn?.content || "").trim().slice(0, 900);
      if (!txt) continue;
      const role = turn.role === "assistant" ? "model" : "user";
      // Gemini v1beta requires contents to start with a user turn and strictly alternate roles
      if (contents.length === 0 && role === "model") continue;
      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts[0].text += `\n${txt}`;
      } else {
        contents.push({ role, parts: [{ text: txt }] });
      }
    }

    if (contents.length > 0 && contents[contents.length - 1].role === "user") {
      contents[contents.length - 1].parts[0].text += `\n${message}`;
    } else {
      contents.push({ role: "user", parts: [{ text: message }] });
    }

    const systemText = buildSystemPrompt(honorific, activeTab, profile, pageContext, guestName);

    const buildGenerationConfig = (model) => {
      // Gemini 3.5 Flash-Lite, 3.6 Flash, and 3.1 Flash-Lite support thinkingLevel: "minimal"
      // (3.6 Flash defaults to "medium" thinking if omitted, adding 6-10s latency and starving short outputs).
      if (/^gemini-3\.(?:5-flash-lite|6-flash|1-flash-lite)$/i.test(model)) {
        return {
          maxOutputTokens: 768,
          thinkingConfig: { thinkingLevel: "minimal" },
        };
      }
      // Gemini 3.8 Flash and Gemini 4 models reject "minimal"; lowest valid level is "low".
      if (/^gemini-(?:3\.8-flash|4-)/i.test(model)) {
        return {
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingLevel: "low" },
        };
      }
      return {
        temperature: 0.3,
        maxOutputTokens: 512,
      };
    };

    const callModelOnce = async (apiKey, model, timeoutMs) => {
      const isGemma = /^gemma-/i.test(model);
      const effectiveContents =
        isGemma && systemText
          ? [
              {
                role: "user",
                parts: [
                  { text: `${systemText}\n\n` },
                  ...(Array.isArray(contents[0]?.parts) ? contents[0].parts : []),
                ],
              },
              ...contents.slice(1),
            ]
          : contents;
      const payload = {
        contents: effectiveContents,
        generationConfig: buildGenerationConfig(model),
      };
      if (systemText && !isGemma) {
        payload.systemInstruction = { parts: [{ text: systemText }] };
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => "");
        let retryableKey = false;
        if (resp.status === 429) {
          retryableKey = true;
          markKeyRateLimited(apiKey, 45000);
          console.warn(`[edge-chat] ${model} HTTP 429 quota failover.`);
        } else if (
          resp.status === 401 ||
          resp.status === 403 ||
          (resp.status === 400 && /api key not valid/i.test(errTxt))
        ) {
          retryableKey = true;
          markKeyRateLimited(apiKey, 3600000);
        } else {
          console.warn(`[edge-chat] ${model} HTTP ${resp.status}: ${errTxt.slice(0, 140)}`);
        }
        const err = new Error(`${model}:HTTP_${resp.status}`);
        err.retryableKey = retryableKey;
        throw err;
      }
      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const rawReply = parts
        .filter((p) => typeof p?.text === "string" && !p?.thought)
        .map((p) => p.text)
        .join("")
        .trim();
      const reply = rawReply
        .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, " ")
        .replace(/[*_`~#>]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!reply) throw new Error(`${model}:EMPTY`);
      preferredKey = apiKey;
      return { reply, model };
    };

    const deadlineMs = Date.now() + 12000;
    const raceModels = async (models, perAttemptTimeoutMs) => {
      const keyPool = getKeyCandidates();
      if (keyPool.length === 0) return null;
      const maxRounds = Math.min(2, keyPool.length);
      for (let round = 0; round < maxRounds; round++) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs < 1500) return null;
        const roundKeys = getKeyCandidates();
        if (roundKeys.length === 0) return null;
        const attemptTimeout = Math.min(perAttemptTimeoutMs, remainingMs);
        try {
          return await Promise.any(
            models.map((m, idx) => {
              // getKeyCandidates() already re-sorts healthy keys to the front and cooled keys to the back.
              const assignedKey = roundKeys[idx % roundKeys.length];
              return callModelOnce(assignedKey, m, attemptTimeout);
            })
          );
        } catch (aggErr) {
          const errs = Array.isArray(aggErr?.errors) ? aggErr.errors : [];
          if (!errs.some((e) => Boolean(e?.retryableKey))) {
            return null;
          }
        }
      }
      return null;
    };

    // Wave 1: Parallel race all three minimal-thinking models across distinct healthy keys (~0.7s-1.8s).
    let winner = await raceModels(
      ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"],
      4500
    );
    if (!winner) {
      // Wave 2: Low-thinking Flash/4 + Gemma 4 31B + alias fallback
      winner = await raceModels(
        ["gemini-3.8-flash", "gemini-4-carbon", "gemma-4-31b-it", "gemini-flash-latest"],
        5500
      );
    }

    if (winner?.reply) {
      return Response.json({
        status: "ok",
        reply: winner.reply,
        model: winner.model,
        honorific,
        provider: "vercel-fluid-gemini",
      });
    }

    return Response.json({ status: "unavailable", detail: "Upstream Gemini models temporarily busy." }, { status: 503 });
  } catch (err) {
    console.error("[edge-chat] Unhandled error:", err?.message || err);
    return Response.json({ status: "error", detail: "Internal edge chat error." }, { status: 500 });
  }
}
