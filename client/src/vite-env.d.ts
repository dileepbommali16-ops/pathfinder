/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_APP_ID?: string;
  readonly VITE_OAUTH_PORTAL_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly [key: string]: string | boolean | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
interface ImportMeta {
  readonly env: ImportMetaEnv;
  readonly dirname?: string;
}

declare global {
  interface Window {
    __DAS_PAGE_CONTEXT__?: Record<string, unknown>;
    dasSocket?: unknown;
    DASFace?: {
      setViseme?: (viseme: string, weight?: number) => void;
      setMood?: (mood: string) => void;
      setSpeaking?: (speaking: boolean) => void;
      [key: string]: unknown;
    };
    __pathfinderBackendStatus?: "online" | "waking" | "offline";
    __pathfinderFetchGuarded?: boolean;
    __PF_LANDING_HEALTH_PING_AT__?: number;
  }
}

export {};
