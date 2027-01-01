import React from "react";
import {
  codingStudioController,
  SUPPORTED_LANGUAGES,
  normalizeLanguage,
} from "./codingStudioController";
import type { CodeTaskPayload } from "./toolRunner";
import type { HudTurn } from "./transcriptUtils";
import { getUserRole } from "@/lib/auth";
import { logDebug } from "@/lib/log";
import { toast } from "sonner";
import {
  AlertCircle,
  Copy,
  Loader2,
  Play,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";

type CodeStudioPanelProps = {
  codeTask: CodeTaskPayload;
  activeLayout: "background" | "docked";
  hudCollapsed: boolean;
  focusMode: boolean;
  editableCode: string;
  editableCodeRef: React.MutableRefObject<string>;
  setEditableCode: React.Dispatch<React.SetStateAction<string>>;
  stdinInput: string;
  stdinInputRef: React.MutableRefObject<string>;
  setStdinInput: React.Dispatch<React.SetStateAction<string>>;
  isRunningCode: boolean;
  runElapsedSec: number;
  compileError: string;
  compileOutput: string;
  stopCodeLive: () => void;
  runCodeLive: () => void;
  setHudTranscript: (text: string) => void;
};

export const CodeStudioPanel: React.FC<CodeStudioPanelProps> = ({
  codeTask,
  activeLayout,
  hudCollapsed,
  focusMode,
  editableCode,
  editableCodeRef,
  setEditableCode,
  stdinInput,
  stdinInputRef,
  setStdinInput,
  isRunningCode,
  runElapsedSec,
  compileError,
  compileOutput,
  stopCodeLive,
  runCodeLive,
  setHudTranscript,
}) => (
  <div
    data-das-ignore="true"
    className={`fixed top-[128px] left-2 right-2 sm:left-auto sm:top-[132px] z-50 sm:w-[min(450px,40vw)] max-w-md max-h-[calc(100vh-196px)] overflow-y-auto bg-[#09090B]/95 backdrop-blur-md border border-white/[0.12] rounded-2xl shadow-2xl p-3 sm:p-4 flex flex-col gap-3 ${activeLayout === "docked" && !hudCollapsed && !focusMode
      ? "sm:right-6 xl:right-[384px] 2xl:right-[424px]"
      : "sm:right-4"
      }`}
  >
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
      <div className="flex items-center gap-2 min-w-0">
        <select
          id="coding-studio-language"
          name="codingStudioLanguage"
          value={normalizeLanguage(codeTask.language)}
          onChange={(e) => {
            const nextLang = normalizeLanguage(e.target.value);
            void codingStudioController.execute({
              action: "switch_language",
              language: nextLang,
            });
          }}
          aria-label="Select Programming Language"
          className="text-xs font-mono font-semibold uppercase px-2.5 py-1 rounded-lg bg-[#141419] border border-white/[0.12] text-[#FAFAFA] focus:outline-none cursor-pointer"
        >
          {SUPPORTED_LANGUAGES.map((lang) => (
            <option key={lang.id} value={lang.id} className="bg-[#09090B] text-[#FAFAFA]">
              {lang.label}
            </option>
          ))}
        </select>
        <span className="font-semibold text-[#FAFAFA] text-sm truncate max-w-[200px]">
          {codeTask.title}
        </span>
        <span className="text-[10px] px-2 py-0.5 rounded bg-[#141419] border border-white/[0.08] text-[#A1A1AA] font-mono tabular-nums">
          {editableCode ? editableCode.split(/\r?\n/).length : 0} lines
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(editableCode)
              .then(() => {
                toast.success("Code copied to clipboard!");
              })
              .catch((err) => { logDebug("AgentLayout", err); });
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
        >
          <Copy className="h-3 w-3 text-[#A1A1AA]" />
          <span>Copy</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void codingStudioController.execute({ action: "delete_code" });
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
          title="Clear / Delete All Code"
        >
          <Trash2 className="h-3 w-3 text-[#A1A1AA]" />
          <span>Clear</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void codingStudioController.execute({ action: "close" });
            setHudTranscript(`Back on your dashboard, ${getUserRole()}.`);
          }}
          className="inline-flex items-center justify-center p-1.5 bg-[#141419] hover:bg-[#1E1E26] border border-white/[0.12] rounded-lg text-xs text-[#FAFAFA] transition cursor-pointer"
          title="Close Compiler Studio"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>

    {codeTask.explanation && (
      <div className="bg-[#0D0D11] border border-white/[0.08] rounded-xl p-3 text-xs text-[#E4E4E7] whitespace-pre-wrap max-h-36 overflow-y-auto">
        <span className="font-semibold text-[#FAFAFA] inline-flex items-center gap-1.5 mb-1">
          <Terminal className="h-3.5 w-3.5 text-[#A1A1AA]" />
          <span>Logic, Structure & Walkthrough:</span>
        </span>
        <div className="leading-relaxed text-[#A1A1AA]">{codeTask.explanation}</div>
      </div>
    )}

    <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-1.5">
      Do not paste secrets, API keys, or personal data — code is executed via the backend remote sandbox.
    </p>

    <textarea
      id="coding-studio-editor"
      name="codingStudioEditor"
      aria-label="Source Code Editor"
      value={editableCode}
      onChange={(e) => {
        editableCodeRef.current = e.target.value;
        setEditableCode(e.target.value);
      }}
      rows={10}
      spellCheck={false}
      className="w-full bg-[#0D0D11] border border-white/[0.1] rounded-xl p-3 font-mono text-xs text-[#FAFAFA] focus:outline-none focus:border-white/30 selection:bg-white/20"
    />

    <div className="flex items-center gap-2">
      <input
        id="coding-studio-stdin"
        name="codingStudioStdin"
        type="text"
        value={stdinInput}
        onChange={(e) => {
          stdinInputRef.current = e.target.value;
          setStdinInput(e.target.value);
        }}
        placeholder="Optional program input (stdin)..."
        className="flex-1 bg-[#0D0D11] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs text-[#FAFAFA] placeholder-[#8A8A92] focus:outline-none focus:border-white/30"
      />
      {isRunningCode && (
        <button
          type="button"
          onClick={stopCodeLive}
          className="px-3.5 py-1.5 bg-[#27272A] hover:bg-[#3F3F46] text-[#FAFAFA] font-semibold rounded-lg text-xs transition cursor-pointer flex items-center gap-1.5 border border-white/[0.18]"
        >
          <Square className="h-3 w-3 fill-current" />
          <span>Stop</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          void runCodeLive();
        }}
        disabled={isRunningCode}
        className={`px-4 py-1.5 font-semibold rounded-lg text-xs transition cursor-pointer flex items-center gap-1.5 border ${isRunningCode
          ? "bg-[#18181D] border-white/[0.1] text-[#A1A1AA] cursor-not-allowed"
          : "bg-[#FAFAFA] hover:bg-white border-white text-[#09090B]"
          }`}
      >
        {isRunningCode ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Play className="h-3 w-3 fill-current" />
        )}
        <span>{isRunningCode ? `Running... (${runElapsedSec}s)` : "Run Code"}</span>
      </button>
    </div>

    <div
      id="coding-studio-output"
      role="status"
      aria-live="polite"
      className={`bg-[#0D0D11] border rounded-xl p-3 font-mono text-xs max-h-40 overflow-y-auto whitespace-pre-wrap ${!isRunningCode && compileError
        ? "border-red-500/40 text-red-400"
        : "border-white/[0.08] text-[#D4D4D8]"
        }`}
    >
      {isRunningCode ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-[#FAFAFA]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FAFAFA] shrink-0" />
            <span>Running... ({runElapsedSec}s)</span>
          </div>
          {runElapsedSec > 15 && (
            <div className="text-[11px] text-amber-300">
              Backend is waking up, this can take up to a minute on the first run
            </div>
          )}
        </div>
      ) : compileError ? (
        <div className="flex items-start gap-2 text-red-400">
          <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-red-400" />
          <span>{compileError}</span>
        </div>
      ) : (
        compileOutput || "Output terminal ready. Click Run Code or tell DAS to run."
      )}
    </div>
  </div>
);

type HudChatProps = {
  earlierHudTurns: HudTurn[];
  userTranscript: string;
  transcript: string;
  transcriptSource: "ai" | "fallback";
  focusMode: boolean;
  maxHeightClass: string;
  boxRef: React.RefObject<HTMLDivElement | null>;
  stickRef: React.MutableRefObject<boolean>;
  handleTranscriptScroll: (
    el: HTMLDivElement,
    stickRef: React.MutableRefObject<boolean>
  ) => void;
  handleRetryFallback: () => void;
};

export const HudChat: React.FC<HudChatProps> = ({
  earlierHudTurns,
  userTranscript,
  transcript,
  transcriptSource,
  focusMode,
  maxHeightClass,
  boxRef,
  stickRef,
  handleTranscriptScroll,
  handleRetryFallback,
}) =>
  earlierHudTurns.length > 0 || userTranscript || transcript ? (
    <div
      ref={boxRef}
      onScroll={(e) => handleTranscriptScroll(e.currentTarget, stickRef)}
      data-testid="das-hud-history"
      aria-label="DAS conversation"
      className={`flex flex-col gap-1 rounded-xl px-2.5 py-1.5 ${maxHeightClass} overflow-y-auto das-scrollbar border border-white/[0.08] bg-[#121216] leading-snug text-[#E4E4E7] ${focusMode ? "text-xs sm:text-sm" : "text-xs"}`}
    >
      {earlierHudTurns.map((turn, i) => (
        <div key={`${i}-${turn.role}`} className="whitespace-pre-wrap">
          {turn.role === "assistant" && turn.source === "fallback" && (
            <div className="mb-1 inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span>Fallback reply — live AI temporarily unavailable</span>
            </div>
          )}
          <div>
            <span className="font-semibold">{turn.role === "user" ? "You" : "DAS"}:</span> {turn.content}
          </div>
        </div>
      ))}
      {userTranscript && (
        <div className="whitespace-pre-wrap">
          <span className="font-semibold">You:</span> {userTranscript}
        </div>
      )}
      {transcript && (
        <div className="whitespace-pre-wrap">
          {transcriptSource === "fallback" && (
            <div className="mb-1 inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span>Fallback reply — live AI temporarily unavailable</span>
              {userTranscript.trim() && (
                <button
                  type="button"
                  onClick={handleRetryFallback}
                  className="ml-1 rounded border border-amber-400/40 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/30 transition cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}
          <div>
            <span className="font-semibold">DAS:</span> {transcript}
          </div>
        </div>
      )}
    </div>
  ) : null;
