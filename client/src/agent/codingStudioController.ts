// client/src/agent/codingStudioController.ts
// Full agent- and UI-controllable state engine for Pathfinder's multi-language Coding Studio.

export interface LanguageSpec {
  id: string;
  label: string;
  extension: string;
  starter: string;
}

export const SUPPORTED_LANGUAGES: LanguageSpec[] = [
  {
    id: "c",
    label: "C (GCC 13)",
    extension: "main.c",
    starter: '#include <stdio.h>\n\nint main(void) {\n    printf("Hello Pathfinder\\n");\n    return 0;\n}\n',
  },
  {
    id: "cpp",
    label: "C++ (G++ 13)",
    extension: "main.cpp",
    starter: '#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello Pathfinder" << endl;\n    return 0;\n}\n',
  },
  {
    id: "python",
    label: "Python 3.11",
    extension: "main.py",
    starter: 'print("Hello Pathfinder")\n',
  },
  {
    id: "java",
    label: "Java 21",
    extension: "Main.java",
    starter: 'class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello Pathfinder");\n    }\n}\n',
  },
  {
    id: "javascript",
    label: "JavaScript (V8)",
    extension: "index.js",
    starter: 'console.log("Hello Pathfinder");\n',
  },
  {
    id: "typescript",
    label: "TypeScript 5.4",
    extension: "index.ts",
    starter: 'const greet = (name: string): string => `Hello ${name}`;\nconsole.log(greet("Pathfinder"));\n',
  },
  {
    id: "sql",
    label: "SQL (SQLite)",
    extension: "query.sql",
    starter: "SELECT 'Hello Pathfinder' AS greeting;\n",
  },
  {
    id: "go",
    label: "Go 1.21",
    extension: "main.go",
    starter: 'package main\nimport "fmt"\nfunc main() {\n    fmt.Println("Hello Pathfinder")\n}\n',
  },
  {
    id: "rust",
    label: "Rust 1.75",
    extension: "main.rs",
    starter: 'fn main() {\n    println!("Hello Pathfinder");\n}\n',
  },
  {
    id: "csharp",
    label: "C# (.NET)",
    extension: "Program.cs",
    starter: 'using System;\nclass Program {\n    static void Main() => Console.WriteLine("Hello Pathfinder");\n}\n',
  },
  {
    id: "php",
    label: "PHP 8",
    extension: "index.php",
    starter: '<?php\necho "Hello Pathfinder\\n";\n',
  },
];

const LANGUAGE_ALIASES: Record<string, string> = {
  c: "c",
  "c language": "c",
  "c lang": "c",
  "c prog": "c",
  "c++": "cpp",
  "c plus plus": "cpp",
  cplusplus: "cpp",
  cpp: "cpp",
  py: "python",
  python: "python",
  python3: "python",
  "python 3": "python",
  java: "java",
  js: "javascript",
  javascript: "javascript",
  node: "javascript",
  nodejs: "javascript",
  "node.js": "javascript",
  ecmascript: "javascript",
  ts: "typescript",
  typescript: "typescript",
  sql: "sql",
  sqlite: "sql",
  mysql: "sql",
  postgres: "sql",
  postgresql: "sql",
  go: "go",
  golang: "go",
  rs: "rust",
  rust: "rust",
  rustlang: "rust",
  "c#": "csharp",
  "c sharp": "csharp",
  cs: "csharp",
  csharp: "csharp",
  dotnet: "csharp",
  ".net": "csharp",
  php: "php",
};

export interface CodingStudioActionArgs {
  action?: string;
  language?: string;
  program_title?: string;
  source_code?: string;
  mode?: "replace" | "append" | "insert_lines" | "replace_lines" | string;
  line_number?: number;
  start_line?: number;
  end_line?: number;
  target_text?: string;
  stdin?: string;
  auto_run?: boolean;
  logic_explanation?: string;
}

export function normalizeLanguage(raw?: string): string {
  const key = String(raw || "python").toLowerCase().replace(/\s+/g, " ").trim();
  return LANGUAGE_ALIASES[key] || "python";
}

export function getLanguageSpec(raw?: string): LanguageSpec {
  const id = normalizeLanguage(raw);
  return SUPPORTED_LANGUAGES.find((s) => s.id === id) || SUPPORTED_LANGUAGES[2];
}

export function getAdjacentLanguage(currentRaw: string, delta: 1 | -1): LanguageSpec {
  const curId = normalizeLanguage(currentRaw);
  const idx = SUPPORTED_LANGUAGES.findIndex((s) => s.id === curId);
  const safeIdx = idx >= 0 ? idx : 0;
  const nextIdx = (safeIdx + delta + SUPPORTED_LANGUAGES.length) % SUPPORTED_LANGUAGES.length;
  return SUPPORTED_LANGUAGES[nextIdx];
}

export function normalizeCodingAction(rawAction?: string): string {
  const act = String(rawAction || "open").toLowerCase().replace(/[\s-]+/g, "_").trim();
  if (["edit_code", "fix_code", "update_code", "replace_code", "modify_code", "append_code", "insert_code", "write"].includes(act)) {
    return "write_code";
  }
  if (["clear_code", "clear", "reset_code", "wipe_code", "delete"].includes(act)) {
    return "delete_code";
  }
  if (["execute", "execute_code", "compile", "compile_code", "run"].includes(act)) {
    return "run_code";
  }
  if (["explain_code", "inspect_code", "analyze_code", "review_code"].includes(act)) {
    return "explain_code";
  }
  if (["next_lang", "next_language"].includes(act)) {
    return "next_language";
  }
  if (["prev_lang", "prev_language", "previous_language"].includes(act)) {
    return "prev_language";
  }
  return act;
}

export function formatNumberedCode(code: string): string {
  const text = String(code || "");
  if (!text) return "(empty)";
  return text
    .split(/\r?\n/)
    .map((line, i) => `${i + 1}: ${line}`)
    .join("\n");
}

export function applyCodeEdit(currentCode: string, args: CodingStudioActionArgs): string {
  const incoming = String(args.source_code ?? "");
  const mode = String(args.mode || "replace").toLowerCase().trim();
  const base = String(currentCode || "");

  if (mode === "append") {
    if (!base.trim()) return incoming;
    return `${base.replace(/\s+$/, "")}\n${incoming}`;
  }

  if (mode === "insert_lines") {
    const lines = base ? base.split(/\r?\n/) : [];
    const rawLine = Number(args.line_number || args.start_line || lines.length + 1);
    const insertIdx = Math.max(0, Math.min(lines.length, rawLine - 1));
    const newLines = incoming.split(/\r?\n/);
    lines.splice(insertIdx, 0, ...newLines);
    return lines.join("\n");
  }

  if (mode === "replace_lines") {
    const lines = base ? base.split(/\r?\n/) : [];
    const start = Math.max(1, Number(args.start_line || args.line_number || 1));
    const end = Math.max(start, Number(args.end_line || start));
    const startIdx = Math.min(lines.length, start - 1);
    const deleteCount = Math.max(0, Math.min(lines.length - startIdx, end - start + 1));
    const newLines = incoming.split(/\r?\n/);
    lines.splice(startIdx, deleteCount, ...newLines);
    return lines.join("\n");
  }

  return incoming;
}

export function applyCodeDelete(currentCode: string, args: CodingStudioActionArgs): string {
  const base = String(currentCode || "");
  const rawTarget = String(args.target_text || "");
  const trimmedTarget = rawTarget.trim();
  const hasRange = args.start_line !== undefined || args.end_line !== undefined || args.line_number !== undefined;

  if (trimmedTarget && trimmedTarget.toUpperCase() !== "ALL") {
    const needle = base.includes(rawTarget) ? rawTarget : trimmedTarget;
    return base
      .split(needle)
      .join("")
      .replace(/\n{2,}/g, "\n")
      .replace(/^\n+/, "");
  }

  if (hasRange && trimmedTarget.toUpperCase() !== "ALL") {
    const lines = base ? base.split(/\r?\n/) : [];
    const start = Math.max(1, Number(args.start_line || args.line_number || 1));
    const end = Math.max(start, Number(args.end_line || start));
    const startIdx = Math.min(lines.length, start - 1);
    const count = Math.max(0, Math.min(lines.length - startIdx, end - start + 1));
    lines.splice(startIdx, count);
    return lines.join("\n");
  }

  return "";
}

type CodingStudioHandler = (args: CodingStudioActionArgs) => Promise<Record<string, any>>;

class CodingStudioController {
  private handler: CodingStudioHandler | null = null;
  private arenaHandler: CodingStudioHandler | null = null;
  private memoryCode = SUPPORTED_LANGUAGES[2].starter;
  private memoryLanguage = "python";

  public registerHandler(fn: CodingStudioHandler | null) {
    this.handler = fn;
  }

  public registerArenaHandler(fn: CodingStudioHandler | null) {
    this.arenaHandler = fn;
  }

  public async execute(args: CodingStudioActionArgs = {}): Promise<Record<string, any>> {
    const rawAct = String(args.action || "open").toLowerCase().replace(/[\s-]+/g, "_").trim();
    const action = normalizeCodingAction(rawAct);
    const normalizedArgs: CodingStudioActionArgs = {
      ...args,
      action,
      ...(rawAct === "append_code" && !args.mode ? { mode: "append" } : {}),
    };

    // Route directly to Slide 03 Live Coding Arena when it is active on screen (unless closing floating studio drawer)
    if (this.arenaHandler && action !== "close") {
      return await this.arenaHandler(normalizedArgs);
    }
    if (this.handler) {
      return await this.handler(normalizedArgs);
    }

    if (action === "next_language" || action === "prev_language") {
      const nextSpec = getAdjacentLanguage(this.memoryLanguage, action === "next_language" ? 1 : -1);
      this.memoryLanguage = nextSpec.id;
      this.memoryCode = normalizedArgs.source_code ?? nextSpec.starter;
    } else if (normalizedArgs.language) {
      this.memoryLanguage = normalizeLanguage(normalizedArgs.language);
    }
    if (action === "write_code") {
      this.memoryCode = applyCodeEdit(this.memoryCode, normalizedArgs);
    } else if (action === "delete_code") {
      this.memoryCode = applyCodeDelete(this.memoryCode, normalizedArgs);
    } else if (action === "switch_language") {
      this.memoryCode = normalizedArgs.source_code ?? getLanguageSpec(this.memoryLanguage).starter;
    }

    return {
      ok: true,
      action,
      language: this.memoryLanguage,
      code: this.memoryCode,
      numbered_code: formatNumberedCode(this.memoryCode),
      line_count: this.memoryCode ? this.memoryCode.split(/\r?\n/).length : 0,
      output: "",
      stderr: "",
      stopped: action === "stop_code",
    };
  }
}

export const codingStudioController = new CodingStudioController();
