import { describe, it, expect, beforeEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ rpc: vi.fn() })),
}));

import {
  isOwnerAccount,
  inferHonorific,
  getUserRole,
  handleAuthLoginDetected,
  setServerIsOwner,
} from "../lib/auth";
import { getCareerAgentResponse } from "../lib/careerAgent";
import { SUPPORTED_LANGUAGES } from "../agent/codingStudioController";
import { tryExecuteClientAutomationIntent, extractRequestedSlides } from "../agent/toolRunner";
import {
  DEFAULT_STUDENT_PROFILE,
  DEMO_GUEST_PROFILE,
  EMPTY_GUEST_PROFILE,
  isProfileUnconfigured,
  buildFreshOnboardingProfile,
  buildInitialProfileFromStorage,
  isPlaceholderCandidateEmail,
  isPlaceholderCandidateName,
  pickCandidateFullName,
} from "../types/profile";

function installMemoryBrowserGlobals() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };

  if (typeof (globalThis as any).CustomEvent === "undefined") {
    vi.stubGlobal(
      "CustomEvent",
      class CustomEventShim<T = any> {
        type: string;
        detail: T;
        constructor(type: string, init?: { detail?: T }) {
          this.type = type;
          this.detail = init?.detail as T;
        }
      }
    );
  }

  vi.stubGlobal("localStorage", mockLocalStorage);
  vi.stubGlobal("window", {
    localStorage: mockLocalStorage,
    location: { search: "" },
    dispatchEvent: vi.fn(() => true),
  });
}

describe("Strict Boss Identity, Honorifics & Builder Knowledge", () => {
  beforeEach(() => {
    installMemoryBrowserGlobals();
    setServerIsOwner(false);
  });

  it("grants Boss strictly from server-verified is_owner and rejects typed-email/name spoofing", () => {
    // Typed emails or names alone MUST NOT escalate to Boss on the client
    expect(isOwnerAccount("dileepbommali16@gmail.com")).toBe(false);
    expect(isOwnerAccount("dileepbommali16-ops@users.noreply.github.com", "dileepbommali16-ops")).toBe(false);
    expect(isOwnerAccount("any@github.local", "Dileep Bommali")).toBe(false);
    expect(inferHonorific("dileepbommali16@gmail.com", "Dileep")).toBe("Sir");
    expect(inferHonorific("arjun@gmail.com", "Arjun")).toBe("Sir");
    // Names never decide gender; only the sign-in choice does.
    expect(inferHonorific("priyankabommali2@gmail.com", "indala gayatri")).toBe("Sir");
    localStorage.setItem("das_signin_honorific", "Madam");
    expect(inferHonorific("priyankabommali2@gmail.com", "indala gayatri")).toBe("Madam");
    localStorage.removeItem("das_signin_honorific");

    // Only when the backend sets is_owner=true does Boss activate
    setServerIsOwner(true);
    expect(isOwnerAccount()).toBe(true);
    expect(inferHonorific("dileepbommali16@gmail.com", "Dileep")).toBe("Boss");

    setServerIsOwner(false);
    expect(isOwnerAccount()).toBe(false);
    expect(isOwnerAccount("guest@pathfinder.ai", "Guest Student")).toBe(false);
  });

  it("blocks Boss escalation for girl or male visitors and persists Madam/Sir properly", () => {
    localStorage.setItem("das_signin_honorific", "Madam");
    const girlRole = handleAuthLoginDetected("priyankabommali2@gmail.com", "indala gayatri");
    expect(girlRole).toBe("Madam");
    expect(getUserRole()).toBe("Madam");

    localStorage.setItem("das_honorific_override", "Boss");
    expect(getUserRole()).toBe("Madam");

    localStorage.removeItem("das_signin_honorific");
    localStorage.removeItem("das_honorific_override");
    const maleRole = handleAuthLoginDetected("arjun@college.edu", "Arjun");
    expect(maleRole).toBe("Sir");
    expect(getUserRole()).toBe("Sir");

    const ownerRole = handleAuthLoginDetected("dileepbommali16@gmail.com", "Dileep", undefined, true);
    expect(ownerRole).toBe("Boss");
    expect(getUserRole()).toBe("Boss");

    // Switching to Guest after Boss or Madam MUST force Guest mode and never leak prior session roles
    localStorage.setItem("das_honorific_override_map", JSON.stringify({ "guest@pathfinder.ai": "Madam" }));
    const guestAfterGirl = handleAuthLoginDetected("guest@pathfinder.ai", "Guest Student");
    expect(guestAfterGirl).toBe("Guest");
    expect(getUserRole()).toBe("Guest");
  });

  it("answers builder ecosystem & screen monitor queries offline without Boss leak", () => {
    handleAuthLoginDetected("priyankabommali2@gmail.com", "indala gayatri");
    const builderAnswer = getCareerAgentResponse(
      "After problem statement what next step? Antigravity vs Cursor vs Claude Code, VS Code RAG folder structure, Vercel Render Cloudflare, ChatGPT vs Gemini AI vs Claude AI",
      [],
      { branch: "CSE", cgpa: 8.2 },
      "Madam"
    );
    expect(builderAnswer).toContain("Madam");
    expect(builderAnswer).not.toContain("Boss");
    expect(builderAnswer).toContain("Antigravity");
    expect(builderAnswer).toContain("Cursor");
    expect(builderAnswer).toContain("Claude Code");
    expect(builderAnswer).toContain("rag_pipeline.py");
    expect(builderAnswer).toContain("Vercel");
    expect(builderAnswer).toContain("Render");
    expect(builderAnswer).toContain("Cloudflare");
  });

  it("replaces generic placeholder candidate names with authenticated user names", () => {
    expect(isPlaceholderCandidateName("Student Candidate")).toBe(true);
    expect(isPlaceholderCandidateName("Guest Student")).toBe(true);
    expect(isPlaceholderCandidateName("Dileep Bommali")).toBe(false);

    expect(pickCandidateFullName("Student Candidate", "Dileep Bommali")).toBe("Dileep Bommali");
    expect(pickCandidateFullName("", "indala gayatri")).toBe("indala gayatri");
    expect(pickCandidateFullName("Priya Sharma", "Dileep Bommali")).toBe("Priya Sharma");
  });

  it("builds fresh onboarding profiles and hydrates signed-in users across reloads without placeholder names", () => {
    const fresh = buildFreshOnboardingProfile("Rohan Verma", "rohan@example.com");
    expect(fresh.fullName).toBe("Rohan Verma");
    expect(fresh.email).toBe("rohan@example.com");
    expect(fresh.onboardingCompleted).toBe(true);

    // Reloading never traps users inside the removed step-wise onboarding wizard
    const reloadedNewUser = buildInitialProfileFromStorage(
      null,
      JSON.stringify({ username: "Rohan Verma", email: "rohan@example.com", is_new_user: true })
    );
    expect(reloadedNewUser.fullName).toBe("Rohan Verma");
    expect(reloadedNewUser.email).toBe("rohan@example.com");
    expect(reloadedNewUser.onboardingCompleted).toBe(true);

    // Reloading with a stale/mismatched email draft falls back to the active signed-in user
    const mismatchedDraft = JSON.stringify({
      ...DEFAULT_STUDENT_PROFILE,
      email: "olduser@example.com",
      fullName: "Old User",
    });
    const switchedUser = buildInitialProfileFromStorage(
      mismatchedDraft,
      JSON.stringify({ username: "indala gayatri", email: "priyankabommali2@gmail.com" })
    );
    expect(switchedUser.fullName).toBe("indala gayatri");
    expect(switchedUser.email).toBe("priyankabommali2@gmail.com");

    // Draft containing placeholder fullName inherits authenticated username
    const placeholderDraft = JSON.stringify({
      ...DEFAULT_STUDENT_PROFILE,
      email: "dileepbommali16@gmail.com",
      fullName: "Student Candidate",
    });
    const repairedDraft = buildInitialProfileFromStorage(
      placeholderDraft,
      JSON.stringify({ username: "Dileep Bommali", email: "dileepbommali16@gmail.com" })
    );
    expect(repairedDraft.fullName).toBe("Dileep Bommali");
    expect(repairedDraft.onboardingCompleted).toBe(true);
  });

  it("never falls back to unrelated blueprints or limited-knowledge phrasing for general factual queries", () => {
    handleAuthLoginDetected("priyankabommali2@gmail.com", "indala gayatri");
    const gkReply = getCareerAgentResponse(
      "who is vangaveeti mohana ranga",
      [],
      { branch: "CSE", cgpa: 8.2 },
      "Madam"
    );
    expect(gkReply.toLowerCase()).not.toContain("28 blueprints");
    expect(gkReply.toLowerCase()).not.toContain("strictly limited");
    expect(gkReply.toLowerCase()).toContain("vangaveeti mohana ranga");
  });

  it("permanently removes Sign Up / New Student and blocking OnboardingWizard across all entry flows", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const signInSrc = fs.readFileSync(path.join(srcRoot, "components/auth/SignInPage.tsx"), "utf-8");
    const homeSrc = fs.readFileSync(path.join(srcRoot, "pages/Home.tsx"), "utf-8");
    const audioSrc = fs.readFileSync(path.join(srcRoot, "agent/audioIO.ts"), "utf-8");
    const collegeSelectorSrc = fs.readFileSync(path.join(srcRoot, "components/common/CollegeSelector.tsx"), "utf-8");
    const collegesSrc = fs.readFileSync(path.join(srcRoot, "data/colleges.ts"), "utf-8");
    const agentLayoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");

    expect(fs.readdirSync(path.join(srcRoot, "components/auth"))).toEqual(["SignInPage.tsx"]);
    expect(signInSrc).not.toContain("Sign Up / New Student");
    expect(signInSrc).not.toContain("Start Onboarding");
    expect(homeSrc).not.toContain("<OnboardingWizard");
    expect(homeSrc).not.toContain("buildFreshOnboardingProfile");
    expect(audioSrc).toContain("echoGuardUntilPerfMs");
    expect(audioSrc).toContain("ttsSpeakSeq");
    expect(collegeSelectorSrc).not.toContain("Real Locations");
    expect(collegesSrc.match(/id:\s*"/g)?.length || 0).toBeGreaterThanOrEqual(100);
    expect(collegesSrc.indexOf("nriu-nriit")).toBeLessThan(collegesSrc.indexOf("vrsec-sahe"));
    expect(agentLayoutSrc).not.toContain("das-attachment-file-input");
    expect(agentLayoutSrc).not.toContain("📎");
  });

  it("greets Boss, Madam, Sir, and Guest cleanly, answers name & capabilities accurately, remembers Guest name, and picks Blueprints", () => {
    handleAuthLoginDetected("dileepbommali16@gmail.com", "Dileep", undefined, true);
    const first = getCareerAgentResponse("hello das", [], { branch: "CSE", cgpa: 8.5 }, "Boss");
    expect(first.split("|||")[0]).toBe("Hi Boss! What can I do for you?");
    expect(first.toLowerCase()).not.toContain("co-pilot");

    const nameReply = getCareerAgentResponse("what is ur name", [], { branch: "CSE" }, "Boss");
    expect(nameReply.split("|||")[0]).toBe("I'm DAS, your assistant.");

    const capReply = getCareerAgentResponse("what you will do", [], { branch: "CSE" }, "Boss");
    expect(capReply.split("|||")[0]).toContain("Boss");
    expect(capReply.split("|||")[0]).toContain("all 6 slides");
    expect(capReply.split("|||")[0]).toContain("11-language online compiler");
    expect(capReply.split("|||")[0]).toContain("GitHub Proof-of-Work");

    const second = getCareerAgentResponse(
      "hi baby",
      [
        { role: "user", content: "hi" },
        { role: "assistant", content: first.split("|||")[0] },
      ],
      { branch: "CSE", cgpa: 8.5 },
      "Boss"
    );
    expect(second.split("|||")[0]).toBe("Hi Boss, I'm here!");
    expect(second.toLowerCase()).not.toContain("what can i do for you");
    expect(second.toLowerCase()).not.toContain("co-pilot");

    const madamFirst = getCareerAgentResponse("hi", [], { branch: "CSE" }, "Madam");
    expect(madamFirst.split("|||")[0]).toBe("Hi Madam! What can I do for you?");
    const madamSecond = getCareerAgentResponse(
      "hi baby",
      [{ role: "user", content: "hi" }, { role: "assistant", content: madamFirst.split("|||")[0] }],
      { branch: "CSE" },
      "Madam"
    );
    expect(madamSecond.split("|||")[0]).toBe("Hi Madam, I'm here!");

    const sirFirst = getCareerAgentResponse("hello", [], { branch: "CSE" }, "Sir");
    expect(sirFirst.split("|||")[0]).toBe("Hi Sir! What can I do for you?");
    const sirSecond = getCareerAgentResponse(
      "hi baby",
      [{ role: "user", content: "hi" }, { role: "assistant", content: sirFirst.split("|||")[0] }],
      { branch: "CSE" },
      "Sir"
    );
    expect(sirSecond.split("|||")[0]).toBe("Hi Sir, I'm here!");

    localStorage.removeItem("das_guest_remembered_name");
    handleAuthLoginDetected("guest@pathfinder.ai", "Guest Student");
    const guestFirst = getCareerAgentResponse("hi", [], { branch: "CSE" }, "Guest");
    expect(guestFirst.split("|||")[0]).toBe("Hi! What can I do for you? May I know your name?");

    const introTurn = getCareerAgentResponse(
      "Hi I am Deepika",
      [{ role: "assistant", content: guestFirst.split("|||")[0] }],
      { branch: "CSE" },
      "Guest"
    );
    expect(introTurn.split("|||")[0]).toContain("Deepika");
    expect(introTurn.split("|||")[0]).toContain("won't ask again");

    const guestSecondHi = getCareerAgentResponse(
      "hi",
      [
        { role: "assistant", content: guestFirst.split("|||")[0] },
        { role: "user", content: "Hi I am Deepika" },
        { role: "assistant", content: introTurn.split("|||")[0] },
      ],
      { branch: "CSE" },
      "Guest"
    );
    expect(guestSecondHi.split("|||")[0]).toBe("Hi Deepika, I'm right here!");
    expect(guestSecondHi.toLowerCase()).not.toContain("know your name");

    const smallProjReply = getCareerAgentResponse(
      "website blueprints lo oka small project pick chesi ivvu",
      [],
      { branch: "CSE" },
      "Guest"
    );
    expect(smallProjReply).toContain("proj-sde-1");
    expect(smallProjReply).toContain("HIGHLIGHT_PROJECT");
    expect(smallProjReply).toContain("STEP 01");

    const platformOverview = getCareerAgentResponse("what is pathfinder", [], { branch: "CSE" }, "Boss");
    expect(platformOverview.toLowerCase()).not.toContain("co-pilot");
  });

  it("does not infer a missing branch or target role and asks only for details a personalized answer needs", () => {
    const generalAnswer = getCareerAgentResponse("what is pathfinder", [], {}, "Guest");
    expect(generalAnswer).not.toContain("CSE");
    expect(generalAnswer).not.toContain("SDE");
    expect(generalAnswer.toLowerCase()).not.toContain("what branch are you in");

    const jobQuestion = getCareerAgentResponse("I want a job", [], {}, "Guest");
    expect(jobQuestion).toContain("What role are you aiming for?");
    expect(jobQuestion.toLowerCase()).not.toContain("what branch are you in");
    const jobAnswerAfterQuestion = getCareerAgentResponse(
      "I want a job",
      [{ role: "assistant", content: jobQuestion.split("|||")[0] }],
      {},
      "Guest"
    );
    expect(jobAnswerAfterQuestion).not.toContain("What role are you aiming for?");
    expect(jobAnswerAfterQuestion).toContain("Target Role: **not provided**");
    expect(jobAnswerAfterQuestion).not.toContain("CSE");
    expect(jobAnswerAfterQuestion).not.toContain("SDE");

    const projectQuestion = getCareerAgentResponse("recommend a project for me", [], {}, "Guest");
    expect(projectQuestion).toContain("What branch are you in?");
    expect(projectQuestion.toLowerCase()).not.toContain("what role are you aiming for");
    const projectAnswerAfterQuestion = getCareerAgentResponse(
      "recommend a project for me",
      [{ role: "assistant", content: projectQuestion }],
      {},
      "Guest"
    );
    expect(projectAnswerAfterQuestion).not.toContain("What branch are you in?");
    expect(projectAnswerAfterQuestion).toContain("general project suggestion");
  });

  it("enforces Puck-only voice (no browser speechSynthesis or alternate voices) and zero-sycophancy & live vision rules across female and male accounts", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const audioSrc = fs.readFileSync(path.join(srcRoot, "agent/audioIO.ts"), "utf-8");
    const socketSrc = fs.readFileSync(path.join(srcRoot, "agent/agentSocket.ts"), "utf-8");
    const voiceMgrSrc = fs.readFileSync(path.join(srcRoot, "audio/voiceManager.ts"), "utf-8");
    const coachSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/AICoachConsole.tsx"), "utf-8");
    const combinedVoiceSrc = [audioSrc, socketSrc, voiceMgrSrc, coachSrc].join("\n");

    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    expect(audioSrc).not.toContain("speechSynthesis.speak(");
    expect(audioSrc).toContain("!options?.forcePuckTts");
    expect(layoutSrc).toContain("{ forcePuckTts: true }");
    expect(combinedVoiceSrc).not.toMatch(/SpeechSynthesisUtterance|Aoede|Kore|Fenrir|Charon|Donovan|fetchDeepgramMp3|playElevenLabs|speakElevenLabs/i);
    expect(audioSrc).not.toContain("CameraEngine");
    expect(audioSrc).not.toContain("startCameraCapture");
    expect(layoutSrc).not.toContain("toggleCamera");
    expect(layoutSrc).not.toContain("📷 Cam");
    expect(socketSrc).toContain("reconnectForAccountSwitch");
    expect(socketSrc).toContain("ZERO SYCOPHANCY");
    expect(socketSrc).toContain("audioRescueTimer");
    expect(audioSrc).toContain("pendingResumeChunks");
  });

  it("removes Boss starter leak from Coding Studio templates and handles live CGPA profile update intent", () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      expect(lang.starter).not.toContain("Hello Boss");
      expect(lang.starter).not.toContain('greet("Boss")');
    }

    const handled = tryExecuteClientAutomationIntent("set my cgpa to 8.9");
    expect(handled).toBe(true);
    const dispatchMock = (window as any).dispatchEvent as ReturnType<typeof vi.fn>;
    const dispatched = dispatchMock.mock.calls.map((c) => c[0]);
    const profEvt = dispatched.find((e) => e?.type === "das-update-profile");
    expect(profEvt).toBeDefined();
    expect(profEvt.detail).toEqual({ field: "cgpa", value: 8.9 });
  });

  it("responds warmly to natural compliments without resetting to a greeting", () => {
    handleAuthLoginDetected("dileepbommali16@gmail.com", "Dileep", undefined, true);
    const praiseReply = getCareerAgentResponse("good", [], { branch: "CSE", cgpa: 8.5 }, "Boss");
    const spoken = praiseReply.split("|||")[0];
    expect(spoken).toContain("Boss");
    expect(spoken).not.toBe("Hi Boss! What's up?");
    expect(spoken.toLowerCase()).not.toContain("what's up");

    const arenaSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/dashboard/LiveCodingInterviewArena.tsx"),
      "utf-8"
    );
    expect(arenaSrc.match(/starterPython:/g)?.length || 0).toBeGreaterThanOrEqual(15);
    expect(arenaSrc.match(/solutionPython:/g)?.length || 0).toBeGreaterThanOrEqual(15);
  });

  it("answers 'hi who i m' with Boss identity instead of falling back to Hi Boss greeting", () => {
    handleAuthLoginDetected("dileepbommali16@gmail.com", "Dileep", undefined, true);
    const idReply = getCareerAgentResponse("hi who i m", [], { branch: "CSD", cgpa: 8.5 }, "Boss");
    const spoken = idReply.split("|||")[0];
    expect(spoken).toContain("Bommali Dileep");
    expect(spoken).not.toContain("What's up");
  });

  it("treats Guest and Sample Student as placeholder names and preloads Demo Guest Profile cleanly while preserving cleared state", () => {
    expect(isPlaceholderCandidateName("Guest")).toBe(true);
    expect(isPlaceholderCandidateName("Sample Student")).toBe(true);
    expect(pickCandidateFullName("Guest", "Priyanka")).toBe("Priyanka");

    const demoGuestProfile = buildInitialProfileFromStorage(
      null,
      JSON.stringify({ email: "guest@pathfinder.ai", username: "Guest Student" })
    );
    expect(demoGuestProfile.cgpa).toBe(DEMO_GUEST_PROFILE.cgpa);
    expect(demoGuestProfile.branch).toBe("CSE");
    expect(isProfileUnconfigured(demoGuestProfile)).toBe(false);

    const clearedGuestProfile = buildInitialProfileFromStorage(
      JSON.stringify(EMPTY_GUEST_PROFILE),
      JSON.stringify({ email: "guest@pathfinder.ai", username: "Guest Student" })
    );
    expect(clearedGuestProfile.cgpa).toBe(0);
    expect(clearedGuestProfile.branch).toBe("");
    expect(clearedGuestProfile.linkedinUrl).toBe("");
    expect(isProfileUnconfigured(clearedGuestProfile)).toBe(true);
    expect(isProfileUnconfigured(EMPTY_GUEST_PROFILE)).toBe(true);
  });

  it("enforces P0 docked DAS stage, honest claims, and clean Footer/SignInPage copy", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const footerSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/Footer.tsx"), "utf-8");
    const loginSrc = fs.readFileSync(path.join(srcRoot, "components/auth/SignInPage.tsx"), "utf-8");
    const landingSrc = fs.readFileSync(path.join(srcRoot, "components/landing/ComputeLandingPage.tsx"), "utf-8");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    const dashboardSrc = fs.readFileSync(path.join(srcRoot, "pages/HomeDashboard.tsx"), "utf-8");

    expect(footerSrc).not.toContain("All 7 subsystems operational");
    expect(footerSrc).not.toContain("support@pathfinder-ai.io");
    expect(footerSrc.toLowerCase()).not.toContain("verified");

    expect(loginSrc).not.toContain("Dileep Bommali");
    expect(loginSrc).not.toContain("Audited");
    expect(loginSrc).not.toContain("System Operational");
    expect(loginSrc).toContain("Your full name");

    expect(landingSrc.toLowerCase()).not.toContain("verified");
    expect(landingSrc.toLowerCase()).not.toContain("audited");

    expect(layoutSrc).toContain("das-stage");
    expect(layoutSrc).toContain("xl:w-[360px]");
    expect(layoutSrc).toContain('export const DAS_LAYOUT: DasLayoutMode = "background"');
    expect(layoutSrc).toContain("onSpeakingStateChange");
    expect(layoutSrc).toContain("SPEAKING_OFF_DEBOUNCE_MS = 400");
    expect(layoutSrc).toContain("translate-x-0 translate-y-0 scale-100");
    expect(layoutSrc).not.toContain("lg:translate-x-[18%]");
    expect(dashboardSrc).toContain("opacity-70");
    expect(dashboardSrc).toContain("Demo Profile (Sample)");
    expect(dashboardSrc).toContain("Clear &amp; enter my details");
    const heroMetricsSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/HeroMetrics.tsx"), "utf-8");
    const norm = (s: string) => s.replace(/\s+/g, " ");
    const SYNTHETIC_PHRASE = "972-record synthetic placement dataset, generated to demonstrate the pipeline";
    expect(heroMetricsSrc).not.toContain('data-das-hero-zone="overview"');
    expect(norm(heroMetricsSrc)).toContain(SYNTHETIC_PHRASE);
    expect(norm(footerSrc)).toContain(SYNTHETIC_PHRASE);
    expect(norm(footerSrc)).toContain("Not real placement records.");
    expect(footerSrc).not.toContain("public-baseline-215");
    expect(footerSrc).not.toContain("215");
    expect(footerSrc).not.toContain("public baseline");
    expect(footerSrc).not.toContain("Placement_Data_Full_Class.csv");
    expect(footerSrc).not.toContain("Institutional data");
    expect(footerSrc).not.toContain("Hyderabad, India");
    expect(footerSrc).not.toContain("Hugging Face");
    expect(norm(landingSrc)).toContain(SYNTHETIC_PHRASE);
    const cohortExplorerSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/CohortExplorer.tsx"), "utf-8");
    expect(norm(cohortExplorerSrc)).toContain(SYNTHETIC_PHRASE);
    expect(cohortExplorerSrc).not.toContain("TPO Institutional Command Center");
    expect(cohortExplorerSrc).not.toContain("NAAC 5.2.1");
    expect(cohortExplorerSrc).not.toContain("Class of {y}");
    const geminiLiveSrc = fs.readFileSync(path.join(srcRoot, "agent/geminiLive.ts"), "utf-8");
    const careerAgentSrc = fs.readFileSync(path.join(srcRoot, "lib/careerAgent.js"), "utf-8");
    const complianceSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/ComplianceModals.tsx"), "utf-8");
    const repoRoot = path.resolve(srcRoot, "../..");
    const liveProxySrc = ["live_proxy.py", "live_instructions.py"]
      .map((name) => fs.readFileSync(path.join(repoRoot, "backend/agent", name), "utf-8"))
      .join("\n");
    const edgeChatSrc = fs.readFileSync(path.join(repoRoot, "api/edge-chat.js"), "utf-8");
    expect(geminiLiveSrc).not.toContain("972 verified");
    expect(liveProxySrc).toContain("DATASET TRANSPARENCY RULE");
    expect(liveProxySrc).toContain("I am DAS, a Gemini Live voice mentor");
    expect(edgeChatSrc).toContain("DATASET TRANSPARENCY RULE");
    expect(edgeChatSrc).toContain("I am DAS, a Gemini Live voice mentor");
    expect(careerAgentSrc).toContain(SYNTHETIC_PHRASE);
    expect(careerAgentSrc).not.toContain("972 real student records");
    expect(careerAgentSrc).not.toContain("972 verified");
    for (const staleSlice of ["198/972", "162/972", "144/972", "96/972", "156/972", "28.4 LPA", "22.0 LPA", "19.5 LPA"]) {
      expect(careerAgentSrc).not.toContain(staleSlice);
    }
    expect(careerAgentSrc).toContain("15.8 LPA");
    expect(careerAgentSrc).toContain("23.7 LPA");
    expect(careerAgentSrc).toContain("12.0 LPA");
    expect(careerAgentSrc).toContain("11.8 LPA");
    const radarBenchSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/CompanyPlacementRadar.tsx"), "utf-8");
    expect(radarBenchSrc).toContain("Illustrative reference ranges, not dataset values");
    expect(radarBenchSrc).toContain("Match Score Estimate");
    expect(complianceSrc).toContain("cross-validated accuracy on the 972-record synthetic placement dataset");
    const myProgressSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/MyProgressJourney.tsx"), "utf-8");
    expect(myProgressSrc).toContain("Computed from your activity in this browser. Demo profile values are labelled as sample.");
    expect(myProgressSrc).not.toContain("real ML scores");
    expect(myProgressSrc).not.toContain("Nothing is pre-filled");
    const faceEffectsSrc = fs.readFileSync(path.join(srcRoot, "agent/FaceEffects.tsx"), "utf-8");
    const avatarSrc = fs.readFileSync(path.join(srcRoot, "agent/Avatar3D.tsx"), "utf-8");
    const indexCssSrc = fs.readFileSync(path.join(srcRoot, "index.css"), "utf-8");
    expect(faceEffectsSrc).toContain('new THREE.Color("#5BC0DE")');
    expect(faceEffectsSrc).not.toContain("#F5F3EF");
    expect(avatarSrc).toContain('color="#5BC0DE"');
    expect(avatarSrc).not.toContain('color="#F5F3EF"');
    expect(layoutSrc).not.toContain("#E5322D");
    expect(layoutSrc).not.toContain("229,50,45");
    expect(dashboardSrc).toContain("duration: 0.12");
    expect(dashboardSrc).not.toContain("duration: 0.25");
    expect(indexCssSrc).toContain("--text-muted: #8a8a92");
    const apiClientSrc = fs.readFileSync(path.join(srcRoot, "lib/apiClient.js"), "utf-8");
    expect(apiClientSrc).toContain("PROD_BACKEND_URL");
    expect(apiClientSrc).toContain("https://pathfinder-backend-sg.onrender.com");
  });

  it("keeps visible mode badges, Addressing Mode UI, and dead handleRoleToggle out of AgentLayout and ProfileSettings", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    const settingsSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/ProfileSettings.tsx"), "utf-8");

    for (const banned of ["Guest Mode", "Madam Mode", "Sir Mode", "Boss Mode", "handleRoleToggle"]) {
      expect(layoutSrc).not.toContain(banned);
    }
    expect(settingsSrc).not.toContain("Addressing Mode");
  });

  it("removes fabricated resume/JD/cohort data, duplicate CTAs, duplicate sprint-roadmap IDs, and invalid DOM nesting", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const resumeModalSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/OnePageResumeModal.tsx"), "utf-8");
    const jdTailorSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/JDCustomTailor.tsx"), "utf-8");
    const cohortSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/CohortExplorer.tsx"), "utf-8");
    const landingSrc = fs.readFileSync(path.join(srcRoot, "components/landing/ComputeLandingPage.tsx"), "utf-8");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    const dashboardSrc = fs.readFileSync(path.join(srcRoot, "pages/HomeDashboard.tsx"), "utf-8");
    const heroSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/HeroMetrics.tsx"), "utf-8");
    const radarSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/CompanyPlacementRadar.tsx"), "utf-8");

    // 1. OnePageResumeModal: zero hardcoded fake projects, stats, or duplicate bars/arrows
    for (const fake of [
      "3,500+ tasks/sec",
      "Distributed Asynchronous Task Queue",
      "50+ concurrent users",
      "150+ DSA problems",
      "candidate@pathfinder.ai",
      "github.com/candidate",
      "leetcode.com/candidate",
      "Institute of Technology",
      "← Back",
    ]) {
      expect(resumeModalSrc).not.toContain(fake);
    }
    expect(resumeModalSrc.match(/onClick=\{handlePrint\}/g)?.length).toBe(1);
    expect(isPlaceholderCandidateEmail("guest@pathfinder.ai")).toBe(true);
    expect(isPlaceholderCandidateEmail("candidate@pathfinder.ai")).toBe(true);
    expect(isPlaceholderCandidateEmail("dileepbommali16@gmail.com")).toBe(false);

    // 2. JDCustomTailor: zero fabricated 42% latency claim, fake projectsCount || 2, or duplicate verdict CTA
    expect(jdTailorSrc).not.toContain("42% p95 response latency");
    expect(jdTailorSrc).not.toContain("projectsCount || 2");
    expect(jdTailorSrc).not.toContain("Math.max(18,");
    expect(jdTailorSrc).not.toContain("Hear DAS JD verdict");

    // 3. CohortExplorer: zero hardcoded recruiters or fake Verified/Accreditation Ready badges
    expect(cohortSrc).not.toContain("TCS, Infosys, Accenture, Product Drives");
    expect(cohortSrc).not.toContain("Accreditation Ready");
    expect(cohortSrc).not.toContain('"972 Records"');

    // 4. ComputeLandingPage & AgentLayout: no nested <main> or nested button inside role="button"
    expect(layoutSrc).not.toMatch(/<main[\s>]/);
    expect(landingSrc).not.toContain('role="button"');
    expect(landingSrc).not.toContain("91.9%");
    expect(landingSrc).not.toContain("89 / 100");

    // 5. Deduplicated DOM IDs, coach CTAs, and honest reference benchmarks
    expect(dashboardSrc.match(/id="sprint-roadmap"/g)?.length).toBe(1);
    expect(heroSrc).not.toContain("Talk to 3D voice coach");
    expect(radarSrc).toContain("Industry Reference Benchmarks");
    expect(radarSrc).not.toContain("Active Campus Drives");
  });

  it("ensures clean copy without TODO placeholders, accurate 6 Workspaces count, unique shader keys, and zero consecutive duplicate words", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const footerSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/Footer.tsx"), "utf-8");
    const landingSrc = fs.readFileSync(path.join(srcRoot, "components/landing/ComputeLandingPage.tsx"), "utf-8");
    const faceEffectsSrc = fs.readFileSync(path.join(srcRoot, "agent/FaceEffects.tsx"), "utf-8");
    const heroMetricsSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/HeroMetrics.tsx"), "utf-8");
    const signInSrc = fs.readFileSync(path.join(srcRoot, "components/auth/SignInPage.tsx"), "utf-8");
    const complianceSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/ComplianceModals.tsx"), "utf-8");

    expect(footerSrc).not.toContain("TODO");
    expect(landingSrc).toContain("6 Workspaces");
    expect(landingSrc).not.toContain("7 Workspaces");
    expect(faceEffectsSrc).toContain("customProgramCacheKey");

    const dupWordRx = /\b([A-Za-z]{3,})\s+\1\b/i;
    for (const src of [footerSrc, heroMetricsSrc, landingSrc, signInSrc, complianceSrc]) {
      const stripped = src
        .replace(/className\s*=\s*"[^"]*"/g, " ")
        .replace(/className\s*=\s*\{`[^`]*`\}/g, " ");
      const textNodes = Array.from(stripped.matchAll(/>([^<>{}]+)</g)).map((m) =>
        m[1].replace(/\s+/g, " ").trim()
      );
      for (const nodeText of textNodes) {
        expect(nodeText).not.toMatch(dupWordRx);
      }
    }
  });

  it("parses multi-slide tour commands accurately, cancels tours cleanly, and prioritizes genuine Live Puck TTS before edge fallback", () => {
    expect(extractRequestedSlides("now explain all 6 slides")).toEqual([
      "overview",
      "resume",
      "interview",
      "projects",
      "analytics",
      "progress",
    ]);
    expect(extractRequestedSlides("now explain slides 4 and 5")).toEqual(["projects", "analytics"]);
    expect(extractRequestedSlides("explain slide four and slide five")).toEqual(["projects", "analytics"]);
    expect(extractRequestedSlides("walk through slides 2 to 4")).toEqual(["resume", "interview", "projects"]);
    expect(extractRequestedSlides("explain slide 4")).toEqual(["projects"]);
    expect(extractRequestedSlides("what is 4 plus 5")).toEqual([]);

    const handled45 = tryExecuteClientAutomationIntent("now explain slides 4 and 5");
    expect(handled45).toBe(true);
    const dispatchMock = (window as any).dispatchEvent as ReturnType<typeof vi.fn>;
    const tourEvt = dispatchMock.mock.calls.map((c) => c[0]).find((e) => e?.type === "das-guided-tour");
    expect(tourEvt).toBeDefined();
    expect(tourEvt.detail?.slides).toEqual(["projects", "analytics"]);

    const srcRoot = path.resolve(__dirname, "..");
    const audioSrc = fs.readFileSync(path.join(srcRoot, "agent/audioIO.ts"), "utf-8");
    const homeSrc = fs.readFileSync(path.join(srcRoot, "pages/Home.tsx"), "utf-8");
    const layoutSrc = fs.readFileSync(path.join(srcRoot, "agent/AgentLayout.tsx"), "utf-8");
    const geminiLiveSrc = fs.readFileSync(path.join(srcRoot, "agent/geminiLive.ts"), "utf-8");
    const coachSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/AICoachConsole.tsx"), "utf-8");
    const socketSrc = fs.readFileSync(path.join(srcRoot, "agent/agentSocket.ts"), "utf-8");
    const arenaSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/LiveCodingInterviewArena.tsx"), "utf-8");
    const mockInterviewSrc = fs.readFileSync(path.join(srcRoot, "components/dashboard/MockInterviewConsole.tsx"), "utf-8");

    // Genuine Gemini Puck Render TTS must be attempted unless a real geo-block cooldown is active.
    const speakBody = audioSrc.slice(audioSrc.indexOf("public async speakTextPuckOrLocal("));
    const voiceTtsIdx = speakBody.indexOf("/api/voice/tts");
    const edgeTtsIdx = speakBody.indexOf("/api/edge-tts");
    expect(voiceTtsIdx).toBeGreaterThan(-1);
    expect(edgeTtsIdx).toBeGreaterThan(voiceTtsIdx);
    expect(speakBody).toContain("canUseSameOriginEdge && Date.now() < this.renderTtsGeoBlockedUntil");
    expect(speakBody).not.toContain('effectiveApiBase.includes("pathfinder-backend-sg.onrender.com")');
    const prefetchBody = audioSrc.slice(audioSrc.indexOf("public async prefetchPuckTts("), audioSrc.indexOf("public async speakTextPuckOrLocal("));
    expect(prefetchBody).not.toContain("isKnownGeoBlockedSg");
    expect(prefetchBody).toContain("Date.now() < this.renderTtsGeoBlockedUntil");

    // WebSocket TTS fallback must await an actual first Puck audio chunk and handle cancellation.
    expect(speakBody).toContain("const liveStarted = await new Promise<boolean>");
    expect(speakBody).toContain("liveSock.cancelPendingVerbatim?.(verbatimToken)");
    expect(speakBody).toContain("onPlaybackStart?.()");

    // Puck playback must return the real PCM playback result, not unconditional success.
    expect(geminiLiveSrc).toContain("return await audioEngine.speakTextPuckOrLocal(clean, API_BASE)");
    expect(geminiLiveSrc).not.toMatch(/await this\\.speakAloud\\(text\\);\\s*return true;/);
    expect(layoutSrc).toContain("DAS Puck voice is unavailable");
    expect(coachSrc).toContain("Gemini Puck voice could not play this sentence");
    expect(socketSrc).toContain("das-puck-voice-error");
    expect(socketSrc).toContain("replay");
    expect(arenaSrc).toContain("Gemini Puck voice could not play the question");
    expect(arenaSrc).toContain("Gemini Puck voice could not play the hiring verdict");
    expect(mockInterviewSrc).toContain("Gemini Puck voice could not play this answer");
    expect(mockInterviewSrc).not.toContain("dasSocket?.speakVerbatim?.(answerText)");

    // Guided tour listener & cancellation cleanup must both be wired in Home.tsx and AgentLayout.tsx
    expect(homeSrc).toContain('addEventListener("das-guided-tour"');
    expect(homeSrc).toContain('removeEventListener("das-guided-tour"');
    expect(homeSrc).toContain('addEventListener("das-cancel-tour"');
    expect(homeSrc).toContain('removeEventListener("das-cancel-tour"');
    expect(layoutSrc).toContain('new CustomEvent("das-cancel-tour")');
  });
});
