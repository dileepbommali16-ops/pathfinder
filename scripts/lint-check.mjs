import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const errors = [];

const fail = (msg) => errors.push(msg);

// 1. Check package.json: build-only tools must stay in devDependencies
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const buildOnlyTools = ["@tailwindcss/vite", "@vitejs/plugin-react", "tailwindcss", "typescript", "vite"];
for (const tool of buildOnlyTools) {
  if (pkg.dependencies && tool in pkg.dependencies) {
    fail(`package.json: move build-only package "${tool}" from dependencies to devDependencies`);
  }
}

// 2. Check vercel.json CSP invariants
const vercelJson = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
if (vercelJson.includes("godbolt.org") || vercelJson.includes("emkc.org")) {
  fail("vercel.json: remove unused godbolt.org / emkc.org origins from CSP");
}
if (!vercelJson.includes("'wasm-unsafe-eval'")) {
  fail("vercel.json: CSP script-src must preserve 'wasm-unsafe-eval' for 3D Face Agent MeshoptDecoder");
}
if (/(?<!wasm-)'unsafe-eval'/.test(vercelJson)) {
  fail("vercel.json: CSP must not include standalone 'unsafe-eval'");
}

// 3. Check client/index.html required tags
const indexHtml = fs.readFileSync(path.join(ROOT, "client/index.html"), "utf8");
if (!indexHtml.includes("/models/facecap.glb")) {
  fail("client/index.html: missing /models/facecap.glb preload link");
}
if (!indexHtml.includes("apple-touch-icon")) {
  fail("client/index.html: missing apple-touch-icon link");
}

// 4. Check careerAgent.js has no fake CGPA/readiness defaults
const careerAgent = fs.readFileSync(path.join(ROOT, "client/src/lib/careerAgent.js"), "utf8");
if (careerAgent.includes(': "7.8"') || careerAgent.includes('"78%"')) {
  fail('client/src/lib/careerAgent.js: remove hardcoded fake defaults ("7.8" / "78%")');
}

// 4b. Verify JS Judge FAQ mirrors stay synced with backend/agent/judge_faq.py
try {
  execFileSync(process.execPath, [path.join(ROOT, "scripts/sync-judge-faq.mjs"), "--check"], { stdio: "pipe" });
} catch (err) {
  fail(`Judge FAQ drift: ${err.stderr?.toString().trim() || err.message}`);
}

// 5. Syntax-check JS modules under api/ and scripts/
const jsCheckTargets = [
  "api/edge-chat.js",
  "api/edge-tts.js",
  "api/edge-live-token.js",
  "scripts/lint-check.mjs",
];
for (const rel of jsCheckTargets) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  try {
    execFileSync(process.execPath, ["--check", abs], { stdio: "pipe" });
  } catch (err) {
    fail(`${rel}: JS syntax error: ${err.stderr?.toString() || err.message}`);
  }
}

if (errors.length > 0) {
  console.error("Pathfinder lint check failed:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log("Pathfinder lint check passed (0 issues).");
