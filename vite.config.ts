import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

const rootDir = process.cwd();
const clientDir = path.resolve(rootDir, "client");

export default defineConfig(({ mode }: { mode: string }) => {
  const rootEnv = loadEnv(mode, rootDir, "VITE_");
  const clientEnv = loadEnv(mode, clientDir, "VITE_");
  if (
    process.env.VITE_GEMINI_API_KEY?.trim() ||
    rootEnv.VITE_GEMINI_API_KEY?.trim() ||
    clientEnv.VITE_GEMINI_API_KEY?.trim()
  ) {
    throw new Error("VITE_GEMINI_API_KEY must not be set: it would be shipped to every browser.");
  }

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": path.resolve(rootDir, "./client/src"),
      },
      dedupe: ["three", "react", "react-dom"],
    },
    root: clientDir,
    publicDir: path.resolve(rootDir, "client/public"),
    server: {
      host: true,
      allowedHosts: ["localhost", "127.0.0.1"],
      proxy: {
        "/api": {
          target: "https://pathfinder-backend-sg.onrender.com",
          changeOrigin: true,
          secure: true,
        },
        "/agent/ws": {
          target: "wss://pathfinder-backend-sg.onrender.com",
          ws: true,
          changeOrigin: true,
          secure: true,
        },
      },
    },
    build: {
      outDir: path.resolve(rootDir, "dist"),
      emptyOutDir: true,
      sourcemap: false,
      // The three.js vendor chunk is just under 1000 kB; warn for anything larger.
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            const norm = id.replace(/\\/g, "/");
            if (!norm.includes("/node_modules/")) return undefined;
            if (
              norm.includes("/node_modules/three/") ||
              norm.includes("/node_modules/@react-three/") ||
              norm.includes("/node_modules/@pixiv/three-vrm/")
            ) {
              return "vendor-three";
            }
            if (norm.includes("/node_modules/recharts/") || norm.includes("/node_modules/d3-")) {
              return "vendor-charts";
            }
            if (
              norm.includes("/node_modules/lucide-react/") ||
              norm.includes("/node_modules/framer-motion/") ||
              norm.includes("/node_modules/@radix-ui/")
            ) {
              return "vendor-ui";
            }
            if (
              norm.includes("/node_modules/react-router-dom/") ||
              norm.includes("/node_modules/react-router/") ||
              norm.includes("/node_modules/react-dom/") ||
              norm.includes("/node_modules/react/") ||
              norm.includes("/node_modules/scheduler/")
            ) {
              return "vendor-react";
            }
            return undefined;
          },
        },
      },
    },
  };
});
