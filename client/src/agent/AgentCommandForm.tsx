import React from "react";
import { Mic, PenLine, SendHorizontal } from "lucide-react";

type AgentCommandFormProps = {
  inputText: string;
  micActive: boolean;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  onToggleMic: () => void;
  onInputFocus: () => void;
  onInputChange: (value: string) => void;
  onRecallPreviousCommand: () => void;
};

export const AgentCommandForm: React.FC<AgentCommandFormProps> = ({
  inputText,
  micActive,
  onSubmit,
  onToggleMic,
  onInputFocus,
  onInputChange,
  onRecallPreviousCommand,
}) => (
  <form onSubmit={onSubmit} autoComplete="off" className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
    <button
      type="button"
      onClick={onToggleMic}
      className={`px-2.5 py-1.5 rounded-xl font-medium text-[11px] transition cursor-pointer flex items-center gap-1.5 border shrink-0 ${micActive
        ? "bg-[#1C1C24] border-white/[0.28] text-[#FAFAFA]"
        : "bg-[#141419] border-white/[0.12] text-[#FAFAFA] hover:bg-[#1E1E26]"
        }`}
      title={micActive ? "Click to Mute Microphone" : "Click to Speak"}
    >
      {micActive ? (
        <>
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FAFAFA] opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#FAFAFA]"></span>
          </span>
          <span>Listening...</span>
        </>
      ) : (
        <>
          <Mic className="h-3.5 w-3.5 text-[#D4D4D8]" />
          <span>Speak</span>
        </>
      )}
    </button>

    <input
      id="das-command-input"
      name="dasCommand"
      type="text"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      value={inputText}
      onFocus={onInputFocus}
      onChange={(event) => onInputChange(event.target.value)}
      placeholder="Ask DAS anything..."
      className="min-w-[100px] flex-1 rounded-xl px-2.5 py-1.5 text-xs text-[#FAFAFA] placeholder-[#8A8A92] focus:outline-none border border-white/[0.1] bg-[#121216] focus:border-white/[0.28]"
    />

    <button
      type="button"
      onClick={onRecallPreviousCommand}
      aria-label="Edit previous command"
      className="px-2 py-1.5 rounded-xl text-[11px] font-medium transition cursor-pointer border border-white/[0.12] bg-[#141419] hover:bg-[#1E1E26] flex items-center gap-1 text-[#FAFAFA] shrink-0"
      title="Edit / Recall Previous Query"
    >
      <PenLine className="h-3 w-3 text-[#D4D4D8]" />
    </button>

    <button
      type="submit"
      aria-label="Send message to DAS"
      className="px-3 py-1.5 rounded-xl text-[11px] font-semibold text-[#09090B] bg-[#FAFAFA] hover:bg-white transition cursor-pointer inline-flex items-center gap-1 shrink-0"
    >
      <span>Send</span>
      <SendHorizontal className="h-3 w-3" />
    </button>
  </form>
);
