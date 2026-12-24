export interface SimulatorProfileInput {
    cgpa?: number;
    codingScore?: number;
    coding?: number;
    communicationScore?: number;
    communication?: number;
    internships?: number;
    backlogs?: number;
    activeBacklogs?: number;
    projectsCount?: number;
    projects?: number;
    technicalSkills?: string[];
    skills?: string[];
    certifications?: string[];
    atsScore?: number;
    tenthPercentage?: number;
    twelfthPercentage?: number;
    githubVerifiedScore?: number | null;
    targetRole?: string;
    githubUrl?: string;
    leetcodeUrl?: string;
}

export interface PredictionResponse {
    chance: number;
    label: string;
    tone: string;
    strengths?: string[];
    priorities?: string[];
    breakdown?: Record<string, number>;
    data_source?: string;
}

export interface GitHubVerifyResponse {
    mode: "repo" | "profile";
    username: string;
    repoName?: string;
    repoFullName?: string;
    repoUrl?: string;
    avatarUrl?: string;
    name?: string;
    bio?: string;
    publicRepos?: number;
    totalStars?: number;
    followers?: number;
    topLanguages?: unknown[];
    authenticityScore: number;
    isVerified: boolean;
    verdict: string;
    accountAgeYears?: number;
    strengths?: string[];
    gaps?: string[];
    repoMetrics?: {
        sizeKb?: number;
        commitsSampled?: number;
        distinctCommitDays?: number;
        fileCount?: number;
        readmeWords?: number;
        hasTests?: boolean;
        hasDocker?: boolean;
        hasCi?: boolean;
        hasManifest?: boolean;
        isFork?: boolean;
        lastPushedDaysAgo?: number;
    };
}

export interface CounterfactualResult {
    action: string;
    detail: string;
    newChance: number;
    delta: number;
}

export interface WhatIfGitHubSimulatorProps {
    profile?: SimulatorProfileInput;
    baselineChance?: number;
    apiBase: string;
    onAskCoach?: (prompt: string) => void;
}

export const HIGH_IMPACT_SKILLS = [
    "AWS",
    "Docker",
    "Kubernetes",
    "System Design",
    "Redis",
    "CI/CD",
    "TypeScript",
    "PyTorch",
];

export function extractBaseSkills(profile?: SimulatorProfileInput): string[] {
    const raw = profile?.technicalSkills ?? profile?.skills ?? [];
    return Array.isArray(raw) ? raw.map((s) => String(s).trim()).filter(Boolean) : [];
}

export function toLangName(item: unknown): string {
    if (typeof item === "string") return item;
    if (Array.isArray(item) && item.length > 0) return String(item[0] ?? "");
    if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        return String(o.language ?? o.name ?? o.lang ?? "");
    }
    return "";
}

export function formatDelta(delta: number): string {
    const text = `${delta.toFixed(1)}%`;
    return delta > 0 ? `+${text}` : text;
}

export function deltaTone(delta: number): string {
    if (delta > 0) return "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
    if (delta < 0) return "border-rose-500/25 bg-rose-500/10 text-rose-300";
    return "border-white/10 bg-white/[0.04] text-[#A1A1AA]";
}

export const LANGUAGE_ALIASES: Record<string, string> = {
    js: "javascript",
    ts: "typescript",
    cpp: "c++",
    golang: "go",
    "node.js": "javascript",
    nodejs: "javascript",
};

export const FRAMEWORK_LANGUAGES: Record<string, string[]> = {
    react: ["typescript", "javascript"],
    "react.js": ["typescript", "javascript"],
    reactjs: ["typescript", "javascript"],
    "next.js": ["typescript", "javascript"],
    nextjs: ["typescript", "javascript"],
    vite: ["typescript", "javascript"],
    fastapi: ["python"],
    django: ["python"],
    flask: ["python"],
    pytorch: ["python"],
    tensorflow: ["python"],
    spring: ["java"],
    "spring boot": ["java"],
};

export const CI_SKILLS = new Set(["ci/cd", "ci", "cicd", "github actions"]);

export function normaliseLanguage(raw: string): string {
    const key = raw.trim().toLowerCase();
    return LANGUAGE_ALIASES[key] ?? key;
}
