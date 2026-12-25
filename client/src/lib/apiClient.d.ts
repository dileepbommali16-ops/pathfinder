export declare const PROD_BACKEND_URL: string;
export declare const getApiBase: () => string;
export declare const API_BASE: string;
export declare const createSecureSessionId: () => string;
export declare const getSessionId: () => string;
export declare const fetchWithTimeout: (url: string, options?: RequestInit, timeoutMs?: number) => Promise<Response>;
export declare const api: {
  get: (path: string, options?: RequestInit) => Promise<any>;
  post: (path: string, body?: any, options?: RequestInit) => Promise<any>;
  delete: (path: string, options?: RequestInit) => Promise<any>;
};
export declare const getToken: () => string;
export declare const setToken: (token: string | null | undefined) => void;
export declare const clearToken: () => void;
export declare const pingBackend: (timeoutMs?: number) => Promise<boolean>;
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
