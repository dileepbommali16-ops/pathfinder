import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const viteConfig = path.join(projectRoot, "vite.config.ts");
const viteBin = path.join(projectRoot, "node_modules", "vite", "bin", "vite.js");

if (!fs.existsSync(viteBin)) {
  console.error("[Pathfinder Build] Vite CLI not found. Run `pnpm install` first.");
  process.exit(1);
}

execFileSync(process.execPath, [viteBin, "build", "--config", viteConfig], {
  cwd: projectRoot,
  stdio: "inherit",
});
