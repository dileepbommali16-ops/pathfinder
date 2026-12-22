import { cn } from "@/lib/utils";
import { ARENA_STORAGE_PREFIX } from "@/lib/arenaSession";
import { logError } from "@/lib/log";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

const CHUNK_RETRY_KEY = "pathfinder_chunk_err_retry";

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logError("ErrorBoundary", { message: error.message, stack: error.stack, componentStack: info.componentStack });
    if (
      typeof window !== "undefined" &&
      (error.message?.includes("Failed to fetch dynamically imported module") ||
        error.message?.includes("Loading chunk"))
    ) {
      if (!sessionStorage.getItem(CHUNK_RETRY_KEY)) {
        sessionStorage.setItem(CHUNK_RETRY_KEY, Date.now().toString());
        window.location.reload();
      }
    }
  }

  private handleReload = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith("pathfinder_") && !key.startsWith(ARENA_STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage restrictions before reload
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-screen p-8 bg-[#000000] text-[#f8fafc]">
          <div className="flex flex-col items-center w-full max-w-2xl p-8 rounded-xl border border-white/[0.08] bg-[#000000] shadow-2xl">
            <AlertTriangle
              size={48}
              className="text-[#ffffff] mb-6 flex-shrink-0"
              aria-hidden="true"
            />

            <h2 className="text-xl font-bold mb-3 text-[#f8fafc]">Something went wrong</h2>
            <p className="text-sm text-[#A1A1AA] text-center mb-6 max-w-md">
              An unexpected display error occurred. Your coding arena progress is preserved — reload to continue.
            </p>

            <button
              type="button"
              onClick={this.handleReload}
              className={cn(
                "flex items-center gap-2 px-6 py-2.5 rounded-xl font-semibold text-xs",
                "bg-[#18181B] text-white hover:bg-[#27272A]",
                "active:scale-95 cursor-pointer shadow-[0_0_20px_rgba(255,255,255,0.3)] transition-all"
              )}
            >
              <RotateCcw size={16} aria-hidden="true" />
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
