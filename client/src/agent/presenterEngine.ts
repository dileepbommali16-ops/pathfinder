/**
 * Live PPT Presenter Choreography Engine for DAS.
 * Synchronizes slide switches, sub-workspace toggles, smooth scrolling, and glowing DOM
 * section spotlights IN REAL TIME while DAS speaks (both live Gemini WS & REST Puck TTS).
 */

import { logDebug } from "@/lib/log";
import { audioEngine } from "./audioIO";

export interface PresenterState {
  active: boolean;
  slideId: string;
  slideLabel: string;
  sectionLabel: string;
  stepIndex: number;
  totalSteps: number;
}

interface SectionCue {
  id: string;
  label: string;
  selector: string;
  subtab?: "coding" | "mock";
  pattern: RegExp;
}

const SLIDE_LABELS: Record<string, string> = {
  overview: "01 Overview",
  resume: "02 JD & Resume Lab",
  interview: "03 Coding & Viva Arena",
  projects: "04 What-If & GitHub Proof",
  analytics: "05 Dataset & Roadmap",
  progress: "06 My Progress",
  profile: "Profile & Settings",
};

const SLIDE_SPEECH_CUES: Array<{ id: string; pattern: RegExp }> = [
  {
    id: "overview",
    pattern: /\b(?:slide\s*(?:0?1|one|first)\b|placement\s+readiness\s+overview)\b/i,
  },
  {
    id: "resume",
    pattern: /\b(?:slide\s*(?:0?2|two|second)\b|jd\s*(?:and|&)\s*resume\s+lab|ats\s+resume\s+studio|resume\s+lab)\b/i,
  },
  {
    id: "interview",
    pattern: /\b(?:slide\s*(?:0?3|three|third)\b|coding\s*(?:and|&)\s*viva\s+arena|live\s+coding\s*(?:and|&)\s*viva|(?:coding|viva)\s+arena)\b/i,
  },
  {
    id: "projects",
    pattern: /\b(?:slide\s*(?:0?4|four|fourth)\b|what[\s-]*if|github\s+proof|counterfactual\s+ml\s+sliders)\b/i,
  },
  {
    id: "analytics",
    pattern: /\b(?:slide\s*(?:0?5|five|fifth)\b|dataset|roadmap|972[\s-]*record\s+synthetic)\b/i,
  },
  {
    id: "progress",
    pattern: /\b(?:slide\s*(?:0?6|six|sixth)\b|my\s+progress|slide\s+six)\b/i,
  },
  {
    id: "profile",
    pattern: /\b(?:profile\s*(?:and|&)\s*settings|top[\s-]*right\s+user\s+badge|single\s+source\s+of\s+truth)\b/i,
  },
];

const SLIDE_SECTION_CUES: Record<string, SectionCue[]> = {
  overview: [
    {
      id: "hero",
      label: "Placement Readiness Gauge",
      selector: "#career-readiness-assessment",
      pattern: /\b(?:readiness\s+(?:score|gauge|percentage|overview)|placement\s+probability|hybrid\s+score|random\s+forest)\b/i,
    },
    {
      id: "skill-gap",
      label: "5-Axis Skill Gap Telemetry",
      selector: "#skill-gap-matrix",
      pattern: /\b(?:skill\s+gap|5[\s-]*axis|five[\s-]*axis|telemetry|vector\s+breakdown)\b/i,
    },
    {
      id: "company-radar",
      label: "Target Company Placement Radar",
      selector: "#placement-radar",
      pattern: /\b(?:company\s+(?:placement\s+)?radar|target\s+compan|google|razorpay|amazon|tcs\s+digital|salesforce)\b/i,
    },
  ],
  resume: [
    {
      id: "ats-scan",
      label: "1 of 2 · ATS Resume Audit",
      selector: "#ats-resume-studio",
      pattern: /\b(?:resume\s+scan|ats\s+resume\s+(?:studio|audit)|drag[\s-]*and[\s-]*drop|pdf\s+scanner|ats\s+score)\b/i,
    },
    {
      id: "jd-tailor",
      label: "2 of 2 · JD Matcher & X-Y-Z Tailor",
      selector: "#jd-custom-tailor",
      pattern: /\b(?:jd\s+(?:matcher|tailor)|job\s+description|missing\s+keyword|x[\s-]*y[\s-]*z|1[\s-]*page\s+ats|one[\s-]*page)\b/i,
    },
  ],
  interview: [
    {
      id: "coding-arena",
      label: "11-Language Live Coding & Viva",
      selector: "#coding-arena-panel",
      subtab: "coding",
      pattern: /\b(?:11[\s-]*language|live\s+compiler|coding\s+arena|complexity\s+viva|hiring\s+committee)\b/i,
    },
    {
      id: "mock-interview",
      label: "Company Mock Interview & STAR Defense",
      selector: "#mock-interview-panel",
      subtab: "mock",
      pattern: /\b(?:company\s+mock\s+interview|mock\s+interview|star\s+project\s+defense|project\s+defense)\b/i,
    },
  ],
  projects: [
    {
      id: "what-if",
      label: "What-If Counterfactual ML Sliders",
      selector: "#what-if-simulator",
      pattern: /\b(?:what[\s-]*if|counterfactual|ml\s+slider|fastest\s+path|75%|roi\s+optimizer)\b/i,
    },
    {
      id: "github-proof",
      label: "GitHub Proof-of-Work Audit",
      selector: "#github-proof-audit",
      pattern: /\b(?:github\s+(?:proof|audit|verifier|repo)|proof[\s-]*of[\s-]*work|verified\s+proof\s+pdf)\b/i,
    },
  ],
  analytics: [
    {
      id: "sprint-roadmap",
      label: "1 of 2 · 6-Week Strategic Roadmap",
      selector: "#sprint-roadmap",
      pattern: /\b(?:6[\s-]*week|six[\s-]*week|sprint\s+(?:plan|roadmap)|weekly\s+milestone)\b/i,
    },
    {
      id: "dataset",
      label: "2 of 2 · 972-Record Dataset Benchmarks",
      selector: "#cohort-explorer",
      pattern: /\b(?:972[\s-]*record|dataset|cohort|salary|lpa|branch\s+filter|csv|benchmark)\b/i,
    },
  ],
  progress: [
    {
      id: "progress-journey",
      label: "Live Progress Trend & History",
      selector: '[data-das-id="progress-journey"]',
      pattern: /\b(?:progress\s+journey|trend\s+line|best\s+ats|activity\s+log|coding\s+arena\s+average|interview\s+average)\b/i,
    },
  ],
  profile: [
    {
      id: "profile-settings",
      label: "Candidate Single Source of Truth",
      selector: '[data-das-id="profile-settings"]',
      pattern: /\b(?:profile\s*(?:and|&)\s*settings|cgpa|backlogs|conversion\s+multiplier|linkedin|single\s+source)\b/i,
    },
  ],
};

const COMPILER_CUES: SectionCue[] = [
  {
    id: "compiler-code",
    label: "Live Code Editor",
    selector: "#coding-studio-editor, #arena-code-editor",
    pattern: /\b(?:line\s+\d|function|loop|recursion|pointer|array|syntax|code\s+editor|wrote\s+the\s+code|here\s+is\s+the\s+code)\b/i,
  },
  {
    id: "compiler-output",
    label: "Live Compiler Output",
    selector: "#coding-studio-output",
    pattern: /\b(?:terminal\s+output|printed|output\s+is|output\s+shows|compiled\s+cleanly|runtime\s+error|compile\s+error)\b/i,
  },
];

type PresenterListener = (state: PresenterState) => void;

class LivePresenterEngine {
  private state: PresenterState = {
    active: false,
    slideId: "overview",
    slideLabel: SLIDE_LABELS.overview,
    sectionLabel: "",
    stepIndex: 0,
    totalSteps: 0,
  };
  private listeners = new Set<PresenterListener>();
  private plannedSlides: string[] = [];
  private speechDrivenSlideCount = 0;
  private lastProcessedLen = 0;
  private lastHighlightedKey = "";
  private activeSpotlightEl: HTMLElement | null = null;
  private activeSpotlightOrigShadow = "";
  private activeSpotlightOrigTransition = "";
  private spotlightClearTimer: number | null = null;
  private autoEndTimer: number | null = null;
  private fallbackTimers: number[] = [];
  private narrationTimer: number | null = null;
  private tourToken = 0;

  public getState(): PresenterState {
    return { ...this.state };
  }

  public subscribe(listener: PresenterListener): () => void {
    this.listeners.add(listener);
    try {
      listener(this.getState());
    } catch (err) { logDebug("presenterEngine", err); }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const snap = this.getState();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch (err) { logDebug("presenterEngine", err); }
    });
  }

  private clearFallbackTimers() {
    while (this.fallbackTimers.length > 0) {
      const id = this.fallbackTimers.pop();
      if (id !== undefined && typeof window !== "undefined") {
        window.clearTimeout(id);
      }
    }
  }

  private clearNarrationTimer() {
    if (this.narrationTimer !== null && typeof window !== "undefined") {
      window.clearInterval(this.narrationTimer);
      this.narrationTimer = null;
    }
  }

  public clearSpotlight() {
    if (this.spotlightClearTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.spotlightClearTimer);
      this.spotlightClearTimer = null;
    }
    if (this.activeSpotlightEl) {
      try {
        this.activeSpotlightEl.style.boxShadow = this.activeSpotlightOrigShadow;
        this.activeSpotlightEl.style.transition = this.activeSpotlightOrigTransition;
        this.activeSpotlightEl.removeAttribute("data-das-spotlight");
      } catch (err) { logDebug("presenterEngine", err); }
      this.activeSpotlightEl = null;
    }
  }

  public spotlightSelector(selector: string, label?: string, scroll = true): boolean {
    if (typeof document === "undefined" || !selector) return false;
    let el: HTMLElement | null = null;
    try {
      el = document.querySelector(selector) as HTMLElement | null;
    } catch {
      el = null;
    }
    if (!el) return false;

    this.clearSpotlight();
    this.activeSpotlightEl = el;
    this.activeSpotlightOrigShadow = el.style.boxShadow || "";
    this.activeSpotlightOrigTransition = el.style.transition || "";
    el.setAttribute("data-das-spotlight", "active");
    el.style.transition = "box-shadow 0.35s ease";
    el.style.boxShadow =
      "0 0 0 2px rgba(91, 192, 222, 0.85), 0 0 32px rgba(91, 192, 222, 0.25)";

    if (scroll) {
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (err) { logDebug("presenterEngine", err); }
    }

    if (label) {
      this.state.sectionLabel = label;
      this.emit();
    }

    if (typeof window !== "undefined") {
      this.spotlightClearTimer = window.setTimeout(() => {
        this.clearSpotlight();
      }, 6500);
    }
    return true;
  }

  private dispatchSlideNavigation(slideId: string) {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("das-toggle-focus", { detail: { focus: false } }));
    window.dispatchEvent(new CustomEvent("das-navigate", { detail: { tab: slideId, fromPresenter: true } }));
  }

  /**
   * Starts a live PPT-style presentation across 1 or more slides.
   * Slides automatically stay in lockstep with live spoken cues; fallback timers only advance
   * if speech transcripts are unavailable (e.g. audio-only mode).
   */
  public startPresentation(slides: string[], fallbackIntervalMs = 8500) {
    // Retained for call-site compatibility; slide progression is transcript-driven, never timer-driven.
    void fallbackIntervalMs;
    const cleanSlides = slides.filter((s) => Boolean(SLIDE_LABELS[s]));
    if (cleanSlides.length === 0) return;

    this.clearFallbackTimers();
    this.clearNarrationTimer();
    this.clearAutoEndTimer();
    this.clearSpotlight();

    this.plannedSlides = cleanSlides;
    this.tourToken += 1;
    this.speechDrivenSlideCount = 0;
    this.lastProcessedLen = 0;
    this.lastHighlightedKey = "";

    const firstSlide = cleanSlides[0];
    this.state = {
      active: true,
      slideId: firstSlide,
      slideLabel: SLIDE_LABELS[firstSlide] || firstSlide,
      sectionLabel: "Presenting live",
      stepIndex: 1,
      totalSteps: cleanSlides.length,
    };
    this.dispatchSlideNavigation(firstSlide);
    this.emit();

    // No wall-clock slide switching: the next slide is opened only after its spoken cue
    // arrives. This prevents long explanations from racing through the entire deck.
  }

  private switchPresenterSlide(slideId: string, bySpeech: boolean) {
    if (!SLIDE_LABELS[slideId]) return;
    if (bySpeech) {
      this.speechDrivenSlideCount += 1;
      this.clearFallbackTimers();
    }
    const idxInPlan = this.plannedSlides.indexOf(slideId);
    const stepIndex = idxInPlan >= 0 ? idxInPlan + 1 : Math.max(1, this.state.stepIndex);
    const totalSteps = this.plannedSlides.length > 0 ? this.plannedSlides.length : 1;

    if (this.state.slideId !== slideId) {
      this.dispatchSlideNavigation(slideId);
      this.lastHighlightedKey = "";
    }
    this.state = {
      ...this.state,
      active: true,
      slideId,
      slideLabel: SLIDE_LABELS[slideId] || slideId,
      sectionLabel: "",
      stepIndex,
      totalSteps,
    };
    this.emit();
  }

  /**
   * Feeds progressive live spoken transcript (from Gemini Live WS or REST timed narration cursor)
   * so slides, sub-tabs, scroll position, and section spotlights execute IN SYNC while DAS talks.
   */
  public syncFromSpokenText(fullSpokenSoFar: string, options?: { allowSlideSwitch?: boolean }) {
    const clean = (fullSpokenSoFar || "").replace(/\s+/g, " ").trim();
    if (!clean) return;

    // Reset tracking cleanly when a new shorter turn begins
    if (clean.length < this.lastProcessedLen) {
      this.lastProcessedLen = 0;
      this.lastHighlightedKey = "";
    }
    const deltaStart = Math.max(0, this.lastProcessedLen - 28);
    const recentWindow = clean.slice(deltaStart);
    this.lastProcessedLen = clean.length;

    const currentContextTab =
      (typeof window !== "undefined" && (window as any).__DAS_PAGE_CONTEXT__?.activeTab) ||
      this.state.slideId ||
      "overview";
    let activeSlide = this.state.active ? this.state.slideId : String(currentContextTab);

    // Casual Q&A / capabilities replies must NEVER auto-activate PPT slide switching or spotlight jumps.
    // Slide switching and section synchronization only execute when Presenter Mode is explicitly active.
    if (!this.state.active) {
      const compilerOpen =
        typeof document !== "undefined" &&
        Boolean(
          document.getElementById("coding-studio-editor") ||
            document.getElementById("arena-code-editor")
        );
      if (compilerOpen) {
        for (const sec of COMPILER_CUES) {
          if (sec.pattern.test(recentWindow)) {
            const key = `${activeSlide}:${sec.id}`;
            if (key === this.lastHighlightedKey) break;
            this.lastHighlightedKey = key;
            this.spotlightSelector(sec.selector, sec.label, false);
            break;
          }
        }
      }
      return;
    }

    // 1. Detect explicit slide transitions in the newly spoken phrase (only inside active Presenter Mode)
    // Short slide names ("Resume Lab", "What-If") also count, but only the NEXT planned slide may open.
    const currentPlanIndex = this.plannedSlides.indexOf(this.state.slideId);
    const nextPlannedSlide =
      currentPlanIndex >= 0 ? this.plannedSlides[currentPlanIndex + 1] : undefined;
    // Local per-slide tour narration owns slide changes (advanceOrEnd), so its words never switch slides.
    const allowSlideSwitch = options?.allowSlideSwitch !== false;
    const slideCue = allowSlideSwitch
      ? SLIDE_SPEECH_CUES.find(
          (cue) =>
            (this.plannedSlides.length === 0 || cue.id === nextPlannedSlide) &&
            cue.pattern.test(recentWindow)
        )
      : undefined;
    if (slideCue && slideCue.id !== activeSlide) {
      this.switchPresenterSlide(slideCue.id, true);
      activeSlide = slideCue.id;
    }

    // 2. Detect live section / card spotlights on the active slide (or open compiler)
    const sectionPool = SLIDE_SECTION_CUES[activeSlide] || [];
    for (const sec of [...COMPILER_CUES, ...sectionPool]) {
      if (sec.pattern.test(recentWindow)) {
        const key = `${activeSlide}:${sec.id}`;
        if (key === this.lastHighlightedKey) break;
        this.lastHighlightedKey = key;

        if (sec.subtab && typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("das-presenter-subtab", { detail: { workspace: sec.subtab } })
          );
        }

        this.state.sectionLabel = sec.label;
        this.emit();

        const tryHighlight = () => this.spotlightSelector(sec.selector, sec.label, true);
        if (!tryHighlight() && typeof window !== "undefined") {
          window.setTimeout(() => {
            tryHighlight();
          }, 320);
        }
        break;
      }
    }
  }

  /**
   * Drives progressive speech-synced execution during REST Puck TTS playback using real audio progress (0..1).
   */
  public startTimedNarration(
    fullReplyText: string,
    getProgressFraction: () => number,
    options?: { allowSlideSwitch?: boolean }
  ) {
    this.clearNarrationTimer();
    const clean = (fullReplyText || "").split("|||")[0].replace(/<!--[\s\S]*?-->/g, " ").trim();
    if (!clean || typeof window === "undefined") return;

    this.lastProcessedLen = 0;
    const startedAt = Date.now();
    const estDurationMs = Math.max(2500, Math.min(45000, clean.length * 62));

    this.narrationTimer = window.setInterval(() => {
      const audioFrac = getProgressFraction();
      const timeFrac = Math.min(1, (Date.now() - startedAt) / estDurationMs);
      const frac = audioFrac > 0 ? audioFrac : timeFrac;
      const revealChars = Math.max(24, Math.floor(clean.length * Math.min(1, frac + 0.04)));
      this.syncFromSpokenText(clean.slice(0, revealChars), options);
      if (frac >= 0.99) {
        this.clearNarrationTimer();
        this.scheduleAutoEnd(2400);
      }
    }, 180);
  }

  private clearAutoEndTimer() {
    if (this.autoEndTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.autoEndTimer);
      this.autoEndTimer = null;
    }
  }

  private scheduleAutoEnd(delayMs = 1800) {
    if (typeof window === "undefined") return;
    this.clearAutoEndTimer();
    this.autoEndTimer = window.setTimeout(() => {
      this.autoEndTimer = null;
      if (this.narrationTimer !== null || audioEngine.isSpeaking()) {
        // Defer deactivation until REST narration and buffered Live audio playback finish draining.
        this.scheduleAutoEnd(1200);
        return;
      }
      this.advanceOrEnd();
    }, delayMs);
  }

  /** Identifies the running tour so queued narration can detect that it was cancelled or replaced. */
  public getTourToken(): number {
    return this.tourToken;
  }

  public isTourCurrent(token: number): boolean {
    return this.state.active && token === this.tourToken;
  }

  private getNextPlannedSlide(): string | undefined {
    const idx = this.plannedSlides.indexOf(this.state.slideId);
    return idx >= 0 ? this.plannedSlides[idx + 1] : undefined;
  }

  /**
   * Called once the current narration has fully drained. While planned slides remain, open the
   * next one and ask the HUD to narrate it (das-presenter-narrate); after the last slide, end.
   * Each step strictly moves forward through a finite plan, so the tour cannot loop.
   */
  private advanceOrEnd() {
    const next = this.state.active ? this.getNextPlannedSlide() : undefined;
    if (!next || typeof window === "undefined") {
      this.stop();
      return;
    }
    this.switchPresenterSlide(next, false);
    window.dispatchEvent(
      new CustomEvent("das-presenter-narrate", { detail: { slideId: next, token: this.tourToken } })
    );
  }

  public onSpeechEnded() {
    this.clearNarrationTimer();
    this.scheduleAutoEnd(1800);
  }

  public stop() {
    this.clearFallbackTimers();
    this.clearNarrationTimer();
    this.clearSpotlight();
    this.clearAutoEndTimer();
    this.plannedSlides = [];
    this.tourToken += 1;
    this.speechDrivenSlideCount = 0;
    this.lastProcessedLen = 0;
    this.lastHighlightedKey = "";
    if (this.state.active) {
      this.state = {
        ...this.state,
        active: false,
        sectionLabel: "",
        stepIndex: 0,
        totalSteps: 0,
      };
      this.emit();
    }
  }
}

export const presenterEngine = new LivePresenterEngine();
