// Regenerates (or verifies with --check) the two JS copies of the judge FAQ from backend/agent/judge_faq.py.
import fs from "node:fs";

const checkOnly = process.argv.includes("--check");
const py = fs.readFileSync("backend/agent/judge_faq.py", "utf-8").replace(/\r\n/g, "\n");
const template = /^JUDGE_FAQ_TEMPLATE = """([\s\S]*?)"""$/m.exec(py)[1];
const accuracy = /^FALLBACK_ML_ACCURACY = "([^"]+)"/m.exec(py)[1];
const faq = template.replace("{ml_accuracy}", accuracy);

let drifted = false;
function syncFile(file, pattern, value) {
  const source = fs.readFileSync(file, "utf-8");
  if (!pattern.test(source)) throw new Error(`FAQ marker not found in ${file}`);
  const updated = source.replace(pattern, () => value);
  if (checkOnly) {
    if (updated.replace(/\r\n/g, "\n") !== source.replace(/\r\n/g, "\n")) {
      console.error(`Judge FAQ out of sync in ${file}. Run: pnpm run sync:faq`);
      drifted = true;
    }
    return;
  }
  fs.writeFileSync(file, updated);
}

const literal = faq.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\\${");
syncFile("client/src/agent/judgeFaq.ts", /export const JUDGE_FAQ_PROMPT = `[\s\S]*?`;/, `export const JUDGE_FAQ_PROMPT = \`${literal}\`;`);
syncFile("api/edge-chat.js", /const JUDGE_FAQ = ".*";/, `const JUDGE_FAQ = ${JSON.stringify(faq)};`);

if (drifted) process.exit(1);
console.log(checkOnly ? "Judge FAQ check passed." : "Judge FAQ synced.");
