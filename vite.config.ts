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
        "@supabase/supabase-js": path.resolve(rootDir, "./client/src/lib/supabaseClient.ts"),
      },
      dedupe: ["three", "react", "react-dom"],
    },
    root: clientDir,
    publicDir: path.resolve(rootDir, "client/public"),
    server: {
      host: true,
      allowedHosts: true,
      proxy: {
        "/api": {
          target: "https://pathfinder-backend-sg.onrender.com",
          changeOrigin: true,
          secure: true,
          headers: {
            Origin: "https://pathfinder-client-fzom.vercel.app",
          },
        },
        "/agent/ws": {
          target: "wss://pathfinder-backend-sg.onrender.com",
          ws: true,
          changeOrigin: true,
          secure: true,
          headers: {
            Origin: "https://pathfinder-client-fzom.vercel.app",
          },
        },
      },
    },
    build: {
      outDir: path.resolve(rootDir, "dist"),
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 3000,
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes("node_modules")) {
              if (id.includes("three") || id.includes("@react-three") || id.includes("@pixiv/three-vrm")) {
                return "vendor-three";
              }
              if (id.includes("recharts") || id.includes("d3-")) {
                return "vendor-charts";
              }
              if (id.includes("lucide-react") || id.includes("framer-motion") || id.includes("gsap") || id.includes("@radix-ui")) {
                return "vendor-ui";
              }
              if (id.includes("react-router-dom") || id.includes("react") || id.includes("react-dom")) {
                return "vendor-react";
              }
            }
          },
        },
      },
    },
  };
});
