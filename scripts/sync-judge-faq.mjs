// Regenerates the two JS copies of the judge FAQ from backend/agent/judge_faq.py.
import fs from "node:fs";

const py = fs.readFileSync("backend/agent/judge_faq.py", "utf-8").replace(/\r\n/g, "\n");
const template = /^JUDGE_FAQ_TEMPLATE = """([\s\S]*?)"""$/m.exec(py)[1];
const accuracy = /^FALLBACK_ML_ACCURACY = "([^"]+)"/m.exec(py)[1];
const faq = template.replace("{ml_accuracy}", accuracy);

function rewrite(file, pattern, value) {
  const source = fs.readFileSync(file, "utf-8");
  if (!pattern.test(source)) throw new Error(`FAQ marker not found in ${file}`);
  fs.writeFileSync(file, source.replace(pattern, () => value));
}

const literal = faq.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
rewrite("client/src/agent/judgeFaq.ts", /export const JUDGE_FAQ_PROMPT = `[\s\S]*?`;/, `export const JUDGE_FAQ_PROMPT = \`${literal}\`;`);
rewrite("api/edge-chat.js", /const JUDGE_FAQ = ".*";/, `const JUDGE_FAQ = ${JSON.stringify(faq)};`);
console.log("Judge FAQ synced.");
