/**
 * voiceManager.ts - Unified DAS Voice Facade
 * - Delegates all speech to central Gemini Live Puck Voice engine
 */

import { logDebug } from "@/lib/log";
import { speaker } from "@/agent/audioIO";

const listeners: ((speaking: boolean) => void)[] = [];

const prevOnState = speaker.onState;
speaker.onState = (speaking: boolean) => {
  prevOnState?.(speaking);
  listeners.forEach((cb) => {
    try {
      cb(speaking);
    } catch (err) { logDebug("voiceManager", err); }
  });
};

export function onVoiceStateChange(cb: (speaking: boolean) => void) {
  listeners.push(cb);
  return () => {
    const idx = listeners.indexOf(cb);
    if (idx >= 0) listeners.splice(idx, 1);
  };
}

export async function playPuckVoice(text: string): Promise<void> {
  if (!text || !text.trim()) return;
  speaker.say(text.trim());
}

export const speak = playPuckVoice;
