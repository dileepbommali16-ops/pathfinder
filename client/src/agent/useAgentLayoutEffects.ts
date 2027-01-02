import { useEffect } from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { CodeTaskPayload } from "./toolRunner";
import type { HudTurn } from "./transcriptUtils";

type TranscriptRefs = {
  transcriptRef: MutableRefObject<string>;
  transcriptSourceRef: MutableRefObject<"ai" | "fallback">;
  userTranscriptRef: MutableRefObject<string>;
};

export function useTranscriptStateRefs(
  transcript: string,
  transcriptSource: "ai" | "fallback",
  userTranscript: string,
  refs: TranscriptRefs
) {
  useEffect(() => {
    refs.transcriptRef.current = transcript;
  }, [transcript]);
  useEffect(() => {
    refs.transcriptSourceRef.current = transcriptSource;
  }, [transcriptSource]);
  useEffect(() => {
    refs.userTranscriptRef.current = userTranscript;
  }, [userTranscript]);
}

type CodeExecutionRefs = {
  codeTaskRef: MutableRefObject<CodeTaskPayload | null>;
  editableCodeRef: MutableRefObject<string>;
  stdinInputRef: MutableRefObject<string>;
  compileOutputRef: MutableRefObject<string>;
  compileErrorRef: MutableRefObject<string>;
  isRunningCodeRef: MutableRefObject<boolean>;
};

export function useCodeExecutionRefs(
  codeTask: CodeTaskPayload | null,
  editableCode: string,
  stdinInput: string,
  compileOutput: string,
  compileError: string,
  isRunningCode: boolean,
  setRunElapsedSec: Dispatch<SetStateAction<number>>,
  refs: CodeExecutionRefs
) {
  useEffect(() => {
    refs.codeTaskRef.current = codeTask;
  }, [codeTask]);
  useEffect(() => {
    refs.editableCodeRef.current = editableCode;
  }, [editableCode]);
  useEffect(() => {
    refs.stdinInputRef.current = stdinInput;
  }, [stdinInput]);
  useEffect(() => {
    refs.compileOutputRef.current = compileOutput;
  }, [compileOutput]);
  useEffect(() => {
    refs.compileErrorRef.current = compileError;
  }, [compileError]);
  useEffect(() => {
    refs.isRunningCodeRef.current = isRunningCode;
    if (!isRunningCode) {
      setRunElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setRunElapsedSec(0);
    const id = window.setInterval(() => {
      setRunElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [isRunningCode]);
}

type TranscriptScrollRefs = {
  compactTranscriptRef: RefObject<HTMLDivElement | null>;
  dockedTranscriptRef: RefObject<HTMLDivElement | null>;
  compactStickBottomRef: MutableRefObject<boolean>;
  dockedStickBottomRef: MutableRefObject<boolean>;
  prevCompactNodeRef: MutableRefObject<HTMLDivElement | null>;
  prevDockedNodeRef: MutableRefObject<HTMLDivElement | null>;
};

export function useTranscriptAutoScroll(
  transcript: string,
  userTranscript: string,
  hudHistory: HudTurn[],
  showAgent: boolean,
  activeLayout: "background" | "docked",
  hudCollapsed: boolean,
  focusMode: boolean,
  refs: TranscriptScrollRefs
) {
  useEffect(() => {
    const compactEl = refs.compactTranscriptRef.current;
    if (compactEl) {
      const mountedFresh = refs.prevCompactNodeRef.current !== compactEl;
      refs.prevCompactNodeRef.current = compactEl;
      if (mountedFresh) refs.compactStickBottomRef.current = true;
      if (refs.compactStickBottomRef.current) {
        compactEl.scrollTop = compactEl.scrollHeight;
      }
    } else {
      refs.prevCompactNodeRef.current = null;
    }

    const dockedEl = refs.dockedTranscriptRef.current;
    if (dockedEl) {
      const mountedFresh = refs.prevDockedNodeRef.current !== dockedEl;
      refs.prevDockedNodeRef.current = dockedEl;
      if (mountedFresh) refs.dockedStickBottomRef.current = true;
      if (refs.dockedStickBottomRef.current) {
        dockedEl.scrollTop = dockedEl.scrollHeight;
      }
    } else {
      refs.prevDockedNodeRef.current = null;
    }
  }, [transcript, userTranscript, hudHistory, showAgent, activeLayout, hudCollapsed, focusMode]);
}
