import React, { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { WireframeFace } from "./WireframeFace";
import { SafeWebGLGuard } from "../components/SafeWebGLGuard";

export type AvatarState = "idle" | "listening" | "thinking" | "speaking";

export interface Avatar3DProps {
  activeTab?: string;
  globalContext?: string;
  textResponse?: string;
  onMicClick?: (micOn: boolean) => void;
  getLevel?: () => number;
  audioLevel?: number;
  state?: AvatarState;
  isListening?: boolean;
  url?: string;
  modelUrl?: string;
  avatarType?: "vrm" | "gltf" | "cyber";
  isOwner?: boolean;
  paused?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

// Global Singleton Guard: Prevents duplicate Three.js Canvases from mounting
let activeAvatarCount = 0;

if (typeof window !== "undefined" && !(window as any).__THREE_CLOCK_WARN_FILTERED__) {
  (window as any).__THREE_CLOCK_WARN_FILTERED__ = true;
  const origWarn = console.warn.bind(console);
  console.warn = (...args: any[]) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("THREE.Clock: This module has been deprecated")
    ) {
      return;
    }
    origWarn(...args);
  };
}

/**
 * Lightweight 2D hologram face shown when WebGL is unavailable (headless browsers, blocked GPU),
 * so DAS still has a visible, state-aware face instead of a bare dot.
 */
const Avatar2DFallback: React.FC<{ state: AvatarState; isListening: boolean }> = ({ state, isListening }) => {
  const speaking = state === "speaking";
  const active = speaking || isListening || state === "thinking";
  return (
    <div
      role="img"
      aria-label="DAS AI avatar"
      data-das-avatar-fallback="2d"
      data-state={state}
      className="flex h-full w-full items-center justify-center"
    >
      <svg
        viewBox="0 0 200 240"
        className={`h-[min(46vh,46vw)] w-auto drop-shadow-[0_0_24px_rgba(91,192,222,0.35)] ${active ? "animate-pulse" : ""}`}
        fill="none"
        stroke="#5BC0DE"
        strokeWidth={2}
      >
        <path d="M100 18c-42 0-68 32-68 78 0 52 30 96 68 96s68-44 68-96c0-46-26-78-68-78Z" fill="rgba(91,192,222,0.08)" />
        <path d="M58 92q14-10 28 0M114 92q14-10 28 0" strokeLinecap="round" />
        <ellipse cx="72" cy="104" rx="9" ry={state === "thinking" ? 3 : 6} fill="#5BC0DE" />
        <ellipse cx="128" cy="104" rx="9" ry={state === "thinking" ? 3 : 6} fill="#5BC0DE" />
        <path d="M100 112v26l-8 6" strokeLinecap="round" strokeLinejoin="round" />
        <ellipse cx="100" cy="160" rx="18" ry={speaking ? 9 : 2.5} fill="rgba(91,192,222,0.25)" />
        <path d="M60 196c10 14 24 22 40 22s30-8 40-22M30 240c6-22 26-34 50-38M170 240c-6-22-26-34-50-38" strokeLinecap="round" />
      </svg>
    </div>
  );
};

export const Avatar3D: React.FC<Avatar3DProps> = React.memo(({
  activeTab = "overview",
  state = "idle",
  isListening = false,
  className = "",
  style = {},
}) => {
  const [isPrimary, setIsPrimary] = useState(false);
  const isDimmed = activeTab === "projects" || activeTab === "analytics";
  const isCompactDevice =
    typeof window !== "undefined" &&
    (window.innerWidth < 1024 ||
      Boolean(window.matchMedia?.("(pointer: coarse)").matches));

  useEffect(() => {
    if (activeAvatarCount === 0) {
      activeAvatarCount = 1;
      setIsPrimary(true);
      return () => {
        activeAvatarCount = 0;
      };
    }
    return undefined;
  }, []);

  // If another instance is already mounted, suppress duplicate render
  if (!isPrimary) return null;

  return (
    <div
      id="das-singleton-avatar"
      className={`fixed inset-0 pointer-events-none z-[1] flex items-center justify-center opacity-100 select-none ${className}`}
      style={{
        ...style,
        opacity: isDimmed ? 0.35 : 1,
        transition: "opacity 350ms ease-in-out",
      }}
    >
      <SafeWebGLGuard fallback={<Avatar2DFallback state={state} isListening={isListening} />}>
        <Canvas
          camera={{ position: [0, 0.04, 4.15], fov: 42 }}
          dpr={isCompactDevice ? [1, 1.25] : [1, 1.5]}
          gl={{
            alpha: true,
            antialias: !isCompactDevice,
            powerPreference: "default",
            failIfMajorPerformanceCaveat: false,
          }}
          onCreated={({ gl }) => {
            const dom = gl?.domElement;
            if (!dom) return;
            const handleLost = (e: Event) => {
              e.preventDefault();
            };
            dom.addEventListener("webglcontextlost", handleLost, false);
          }}
          style={{ width: "100%", height: "100%", pointerEvents: "none" }}
        >
          <ambientLight intensity={1.8} />
          <pointLight position={[4, 4, 5]} intensity={3.2} color="#5BC0DE" />
          <pointLight position={[-4, -2, 4]} intensity={2.4} color="#5BC0DE" />
          <React.Suspense fallback={null}>
            <WireframeFace state={state} isListening={isListening} />
          </React.Suspense>
        </Canvas>
      </SafeWebGLGuard>
    </div>
  );
});

export default Avatar3D;
