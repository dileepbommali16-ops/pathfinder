import { GitHubProofPanel } from "./GitHubProofPanel";
import { apiFetch } from "@/lib/apiClient";
import { buildPlacementProofReportHtml } from "@/lib/reports/githubReport";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { type PredictionResponse, type GitHubVerifyResponse, type CounterfactualResult, type WhatIfGitHubSimulatorProps, HIGH_IMPACT_SKILLS, extractBaseSkills, toLangName, formatDelta, deltaTone, FRAMEWORK_LANGUAGES, CI_SKILLS, normaliseLanguage } from "./simulatorHelpers";
export { type SimulatorProfileInput } from "./simulatorHelpers";

export const WhatIfGitHubSimulator: React.FC<WhatIfGitHubSimulatorProps> = ({
    profile,
    baselineChance,
    apiBase,
    onAskCoach,
}) => {
    const hasProfileBaseline = Number(profile?.cgpa) > 0;
    const initialCgpa = Math.max(5.0, Math.min(10.0, Number(profile?.cgpa) || 5.0));
    const initialCoding = Math.max(1.0, Math.min(10.0, Number(profile?.codingScore ?? profile?.coding) || 1.0));
    const initialComm = Math.max(1.0, Math.min(10.0, Number(profile?.communicationScore ?? profile?.communication) || 1.0));
    const initialInternships = Math.max(0, Math.min(5, Number(profile?.internships) || 0));
    const initialProjects = Math.max(0, Math.min(10, Number(profile?.projectsCount ?? profile?.projects) || 0));
    const initialBacklogs = Math.max(0, Math.min(5, Number(profile?.backlogs ?? profile?.activeBacklogs) || 0));
    const baseSkills = useMemo(() => extractBaseSkills(profile), [profile]);

    const [cgpa, setCgpa] = useState<number>(initialCgpa);
    const [coding, setCoding] = useState<number>(initialCoding);
    const [communication, setCommunication] = useState<number>(initialComm);
    const [internships, setInternships] = useState<number>(initialInternships);
    const [projectsCount, setProjectsCount] = useState<number>(initialProjects);
    const [backlogs, setBacklogs] = useState<number>(initialBacklogs);
    const [extraSkills, setExtraSkills] = useState<string[]>([]);

    // Keep sliders genuinely synced whenever the user's Profile changes
    useEffect(() => {
        setCgpa(initialCgpa);
        setCoding(initialCoding);
        setCommunication(initialComm);
        setInternships(initialInternships);
        setProjectsCount(initialProjects);
        setBacklogs(initialBacklogs);
    }, [initialCgpa, initialCoding, initialComm, initialInternships, initialProjects, initialBacklogs]);

    const [simResult, setSimResult] = useState<PredictionResponse | null>(null);
    const [initialSimChance, setInitialSimChance] = useState<number | null>(null);
    const [simLoading, setSimLoading] = useState<boolean>(false);
    const [simError, setSimError] = useState<string>("");

    const [optimizing, setOptimizing] = useState<boolean>(false);
    const [counterfactuals, setCounterfactuals] = useState<CounterfactualResult[]>([]);

    const [githubInput, setGithubInput] = useState<string>(profile?.githubUrl || "");
    const [ghLoading, setGhLoading] = useState<boolean>(false);
    const [ghError, setGhError] = useState<string>("");
    const [ghResult, setGhResult] = useState<GitHubVerifyResponse | null>(null);

    const debounceRef = useRef<number | null>(null);
    const verifyRequestRef = useRef(0);

    const combinedSkills = useMemo(() => {
        return Array.from(new Set([...baseSkills, ...extraSkills]));
    }, [baseSkills, extraSkills]);

    const buildPredictPayload = useCallback(
        (overrides: Record<string, unknown> = {}) => ({
            cgpa,
            coding,
            communication,
            internships,
            backlogs,
            projects_count: projectsCount,
            skills: combinedSkills,
            certifications: Array.isArray(profile?.certifications) ? profile.certifications : [],
            ...(profile?.atsScore != null && Number(profile.atsScore) > 0
                ? { ats_score: Number(profile.atsScore) }
                : {}),
            tenth_percentage: Number(profile?.tenthPercentage ?? 0),
            twelfth_percentage: Number(profile?.twelfthPercentage ?? 0),
            target_role: profile?.targetRole || "Software Development Engineer (SDE)",
            github_url: githubInput || profile?.githubUrl || "",
            leetcode_url: profile?.leetcodeUrl || "",
            ...(ghResult
                ? { github_verified_score: ghResult.authenticityScore }
                : profile?.githubVerifiedScore
                    ? { github_verified_score: profile.githubVerifiedScore }
                    : {}),
            ...overrides,
        }),
        [
            cgpa,
            coding,
            communication,
            internships,
            backlogs,
            projectsCount,
            combinedSkills,
            profile?.certifications,
            profile?.atsScore,
            profile?.tenthPercentage,
            profile?.twelfthPercentage,
            profile?.githubVerifiedScore,
            profile?.targetRole,
            profile?.githubUrl,
            profile?.leetcodeUrl,
            githubInput,
            ghResult,
        ]
    );

    const runLiveSimulation = useCallback(async () => {
        if (!hasProfileBaseline) {
            setSimResult(null);
            setSimError("");
            return;
        }
        setSimLoading(true);
        setSimError("");
        try {
            const res = await apiFetch(`${apiBase}/api/predict`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(buildPredictPayload()),
            });
            if (!res.ok) throw new Error(`Prediction API returned ${res.status}`);
            const data: PredictionResponse = await res.json();
            setSimResult(data);
            setInitialSimChance((prev) => (prev === null ? data.chance : prev));
        } catch (err) {
            setSimError(err instanceof Error ? err.message : "Could not reach ML prediction engine.");
        } finally {
            setSimLoading(false);
        }
    }, [apiBase, buildPredictPayload, hasProfileBaseline]);

    useEffect(() => {
        if (debounceRef.current) window.clearTimeout(debounceRef.current);
        debounceRef.current = window.setTimeout(() => {
            void runLiveSimulation();
        }, 320);
        return () => {
            if (debounceRef.current) window.clearTimeout(debounceRef.current);
        };
    }, [runLiveSimulation]);

    const runCounterfactualOptimizer = async () => {
        setOptimizing(true);
        setCounterfactuals([]);
        const currentScore = simResult?.chance ?? (baselineChance ?? initialSimChance ?? 0);

        const scenarios: { action: string; detail: string; overrides: Record<string, unknown> }[] = [
            {
                action: "Verify GitHub Proof (85/100)",
                detail: "Unlocks Proof-Verified tier",
                overrides: { github_verified_score: 85 },
            },
            {
                action: "Pass ATS Resume Scan (85%)",
                detail: "Unlocks Resume Evidence",
                overrides: { ats_score: 85 },
            },
            {
                action: "+1 Real Internship",
                detail: `Internships ${internships} → ${Math.min(5, internships + 1)}`,
                overrides: { internships: Math.min(5, internships + 1) },
            },
            {
                action: "Add Cloud & System Design",
                detail: "+ AWS, Docker, System Design",
                overrides: {
                    skills: Array.from(new Set([...combinedSkills, "AWS", "Docker", "System Design"])),
                },
            },
            {
                action: "Boost Coding Index (+1.5)",
                detail: `Coding ${coding.toFixed(1)} → ${Math.min(10, coding + 1.5).toFixed(1)}`,
                overrides: { coding: Math.min(10, Number((coding + 1.5).toFixed(1))) },
            },
            {
                action: "Raise CGPA (+0.5)",
                detail: `CGPA ${cgpa.toFixed(1)} → ${Math.min(10, cgpa + 0.5).toFixed(1)}`,
                overrides: { cgpa: Math.min(10, Number((cgpa + 0.5).toFixed(1))) },
            },
            {
                action: "Build +2 Deployed Projects",
                detail: `Projects ${projectsCount} → ${Math.min(12, projectsCount + 2)}`,
                overrides: { projects_count: Math.min(12, projectsCount + 2) },
            },
        ];

        try {
            const results = await Promise.all(
                scenarios.map(async (sc) => {
                    const res = await apiFetch(`${apiBase}/api/predict`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(buildPredictPayload(sc.overrides)),
                    });
                    if (!res.ok) return null;
                    const data: PredictionResponse = await res.json();
                    const newChance = Number(data.chance.toFixed(1));
                    return {
                        action: sc.action,
                        detail: sc.detail,
                        newChance,
                        delta: Number((newChance - currentScore).toFixed(1)),
                    };
                })
            );

            const ranked = results
                .filter((r): r is CounterfactualResult => r !== null)
                .sort((a, b) => b.delta - a.delta);
            setCounterfactuals(ranked);
        } catch {
            setSimError("Counterfactual optimizer could not reach backend.");
        } finally {
            setOptimizing(false);
        }
    };

    const runGitHubVerify = async (e?: React.FormEvent) => {
        e?.preventDefault();
        const cleaned = githubInput.trim();
        setGhResult(null);
        if (!cleaned) {
            setGhError("Enter a GitHub username (e.g. octocat) or repository URL.");
            return;
        }
        const requestId = ++verifyRequestRef.current;
        setGhLoading(true);
        setGhError("");
        try {
            const res = await apiFetch(`${apiBase}/api/verify-github`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url_or_username: cleaned }),
            });
            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData?.detail || `GitHub verifier returned ${res.status}`);
            }
            const data: GitHubVerifyResponse = await res.json();
            if (requestId !== verifyRequestRef.current) return;
            setGhResult(data);
        } catch (err) {
            if (requestId !== verifyRequestRef.current) return;
            setGhResult(null);
            setGhError(err instanceof Error ? err.message : "Failed to verify GitHub profile/repo.");
        } finally {
            if (requestId === verifyRequestRef.current) setGhLoading(false);
        }
    };

    const resetSliders = () => {
        setCgpa(initialCgpa);
        setCoding(initialCoding);
        setCommunication(initialComm);
        setInternships(initialInternships);
        setProjectsCount(initialProjects);
        setBacklogs(initialBacklogs);
        setExtraSkills([]);
        setCounterfactuals([]);
    };

    const toggleSkill = (skill: string) => {
        setExtraSkills((prev) =>
            prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]
        );
    };

    const effectiveBaseline = baselineChance ?? initialSimChance ?? simResult?.chance ?? 0;
    const liveChance = Math.max(0, Math.min(100, Number((simResult?.chance ?? effectiveBaseline).toFixed(1))));
    const deltaFromBase = Number((liveChance - effectiveBaseline).toFixed(1));

    const topLangLabels = useMemo(
        () => (ghResult?.topLanguages || []).map(toLangName).filter(Boolean),
        [ghResult]
    );

    const skillCrossCheck = useMemo(() => {
        if (!ghResult) return { proven: [] as string[], unproven: [] as string[] };
        const langs = new Set(topLangLabels.map(normaliseLanguage));
        const hasDocker = Boolean(ghResult.repoMetrics?.hasDocker) || langs.has("dockerfile");
        const hasCi = Boolean(ghResult.repoMetrics?.hasCi);
        const proven: string[] = [];
        const unproven: string[] = [];

        for (const skill of baseSkills) {
            const key = normaliseLanguage(skill);
            const frameworkLangs = FRAMEWORK_LANGUAGES[key] ?? [];
            const isProven =
                langs.has(key) ||
                frameworkLangs.some((lang) => langs.has(lang)) ||
                (key === "docker" && hasDocker) ||
                (CI_SKILLS.has(key) && hasCi);
            if (isProven) {
                proven.push(skill);
            } else {
                unproven.push(skill);
            }
        }
        return { proven, unproven };
    }, [ghResult, baseSkills, topLangLabels]);

    const handleDownloadProofReport = () => {
        const targetRole = profile?.targetRole || "Software Development Engineer (SDE)";
        const dateStr = new Date().toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
        });
        const html = buildPlacementProofReportHtml({
            targetRole,
            dateStr,
            simLabel: simResult?.label || "Random Forest ML Assessment",
            liveChance,
            cgpa,
            coding,
            communication,
            internships,
            projectsCount,
            backlogs,
            ghResult,
            topLangLabels,
            skillCrossCheck,
            counterfactuals,
        });
        const win = window.open("", "_blank", "width=900,height=720");
        if (win) {
            win.document.open();
            win.document.write(html);
            win.document.close();
        }
    };

    return (
        <div className="space-y-6">
            {/* Compact Header Bar */}
            <div className="pf-titanium-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#09090B]/95 px-5 py-4">
                <div>
                    <h2 className="text-lg font-semibold tracking-tight text-[#FAFAFA] sm:text-xl">
                        What-If ML Simulator &amp; GitHub Proof Verifier
                    </h2>
                    <p className="text-xs text-[#8A8A92]">
                        Simulate Random Forest placement odds, rank highest-ROI upgrades, and verify real GitHub code.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={resetSliders}
                        className="inline-flex h-10 items-center rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-white/[0.08]"
                    >
                        Reset Sliders
                    </button>
                </div>
            </div>

            {/* Main 2-Column Workspace */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* LEFT COLUMN: Interactive What-If ML Simulator */}
                <div id="what-if-simulator" className="pf-titanium-card space-y-5 rounded-2xl border border-white/[0.08] bg-[#09090B]/90 p-6 backdrop-blur-md lg:col-span-7">
                    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
                        <div>
                            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#8A8A92]">
                                Live Simulated Readiness Score
                            </p>
                            <div className="mt-1.5 flex items-baseline gap-3">
                                <span className="text-4xl font-semibold tabular-nums tracking-tight text-[#FAFAFA]">
                                    {liveChance.toFixed(1)}%
                                </span>
                                <span className={`rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${deltaTone(deltaFromBase)}`}>
                                    <span className="sr-only">Change: </span>
                                    {formatDelta(deltaFromBase)}{" "}vs current
                                </span>
                            </div>
                            <p className="mt-1.5 text-xs text-[#8A8A92]">
                                {simLoading
                                    ? "Recalculating on Random Forest ML engine..."
                                    : simResult?.label || "Random Forest ML Engine"}
                            </p>
                        </div>

                        <button
                            type="button"
                            onClick={runCounterfactualOptimizer}
                            disabled={optimizing || !hasProfileBaseline}
                            className="pf-btn-primary inline-flex h-10 items-center rounded-xl bg-[#FAFAFA] px-4 text-xs font-semibold text-[#09090B] transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                            {optimizing ? "Running ML Scenarios..." : "Find Fastest Path to 75%+"}
                        </button>
                    </div>

                    {/* Monochrome Titanium Progress Bar with 75% Tier-1 Marker */}
                    <div>
                        <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] text-[#8A8A92]">
                            <span>0%</span>
                            <span className="text-[#D4D4D8]">Tier-1 Cutoff · 75%</span>
                            <span>100%</span>
                        </div>
                        <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                                className="h-full rounded-full bg-[#FAFAFA] transition-[width] duration-300"
                                style={{ width: `${liveChance}%` }}
                            />
                            <div
                                className="absolute top-0 h-full w-0.5 bg-white/60"
                                style={{ left: "75%" }}
                                title="Tier-1 Cutoff (75%)"
                            />
                        </div>
                    </div>

                    {simError && (
                        <p className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                            {simError}
                        </p>
                    )}

                    {!hasProfileBaseline && (
                        <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
                            Complete your Profile (CGPA and branch) to run the simulator on your real numbers.
                        </p>
                    )}

                    {/* Interactive Sliders Grid */}
                    <p className="font-mono text-[11px] text-[#8A8A92]">
                        Auto-synced from your Profile · Drag sliders to test future scenarios (won&apos;t overwrite your saved Profile)
                    </p>
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                        {[
                            { label: "CGPA", value: cgpa, display: cgpa.toFixed(1), min: 5.0, max: 10.0, step: 0.1, onChange: setCgpa },
                            { label: "Coding Index (DSA)", value: coding, display: `${coding.toFixed(1)} / 10`, min: 1.0, max: 10.0, step: 0.1, onChange: setCoding },
                            { label: "Communication & Viva", value: communication, display: `${communication.toFixed(1)} / 10`, min: 1.0, max: 10.0, step: 0.1, onChange: setCommunication },
                            { label: "Internships", value: internships, display: String(internships), min: 0, max: 5, step: 1, onChange: setInternships },
                            { label: "Deployed Projects", value: projectsCount, display: String(projectsCount), min: 0, max: 10, step: 1, onChange: setProjectsCount },
                            { label: "Active Backlogs", value: backlogs, display: String(backlogs), min: 0, max: 5, step: 1, onChange: setBacklogs },
                        ].map((item) => {
                            const fieldId = `whatif-slider-${item.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
                            return (
                            <div
                                key={item.label}
                                className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5"
                            >
                                <div className="mb-2 flex items-center justify-between text-xs">
                                    <label htmlFor={fieldId} className="font-medium text-[#A1A1AA]">{item.label}</label>
                                    <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">{item.display}</span>
                                </div>
                                <input
                                    id={fieldId}
                                    name={fieldId}
                                    aria-label={item.label}
                                    type="range"
                                    min={item.min}
                                    max={item.max}
                                    step={item.step}
                                    value={item.value}
                                    onChange={(e) => item.onChange(Number(e.target.value))}
                                    className="h-1.5 w-full cursor-pointer accent-white"
                                />
                            </div>
                            );
                        })}
                    </div>

                    {/* High-Impact Skill Toggles */}
                    <div>
                        <p className="mb-2.5 text-xs font-medium text-[#8A8A92]">
                            Toggle High-Impact Skills to Simulate Resume Upgrades:
                        </p>
                        <div className="flex flex-wrap gap-2">
                            {HIGH_IMPACT_SKILLS.map((skill) => {
                                const alreadyInProfile = baseSkills.some(
                                    (s) => s.toLowerCase() === skill.toLowerCase()
                                );
                                const active = alreadyInProfile || extraSkills.includes(skill);
                                return (
                                    <button
                                        key={skill}
                                        type="button"
                                        disabled={alreadyInProfile}
                                        title={alreadyInProfile ? "Already on your profile, so it is counted in your baseline" : `Simulate adding ${skill}`}
                                        aria-label={alreadyInProfile ? `${skill} is already on your profile` : `Simulate adding ${skill}`}
                                        aria-pressed={active}
                                        onClick={() => toggleSkill(skill)}
                                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-[11px] font-medium transition-colors ${alreadyInProfile
                                            ? "border-white/20 bg-white/[0.08] text-[#D4D4D8] opacity-80"
                                            : active
                                                ? "border-[#FAFAFA] bg-[#FAFAFA] text-[#09090B]"
                                                : "border-white/[0.1] bg-white/[0.02] text-[#A1A1AA] hover:border-white/25 hover:text-[#FAFAFA]"
                                            }`}
                                    >
                                        {alreadyInProfile && <Check className="h-3 w-3" />}
                                        <span>{alreadyInProfile ? skill : active ? `+ ${skill}` : skill}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Counterfactual Optimizer Results */}
                    {counterfactuals.length > 0 && (
                        <div className="rounded-xl border border-white/[0.1] bg-white/[0.02] p-4">
                            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#A1A1AA]">
                                ML Sensitivity Ranking — Highest ROI Actions
                            </p>
                            <div className="mt-3 space-y-2">
                                {counterfactuals.map((cf, idx) => (
                                    <div
                                        key={cf.action}
                                        className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#09090B]/90 px-3.5 py-2.5 text-xs"
                                    >
                                        <div>
                                            <span className="mr-2 font-mono text-[#8A8A92]">0{idx + 1}</span>
                                            <span className="font-medium text-[#FAFAFA]">{cf.action}</span>
                                            <span className="ml-2 text-[#8A8A92]">({cf.detail})</span>
                                        </div>
                                        <div className="flex items-center gap-2 font-mono tabular-nums">
                                            <span className="text-[#A1A1AA]">{cf.newChance.toFixed(1)}%</span>
                                            <span
                                                className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${cf.delta > 0
                                                    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
                                                    : "border-white/10 bg-white/[0.04] text-[#8A8A92]"
                                                    }`}
                                            >
                                                {cf.delta > 0 ? `+${cf.delta.toFixed(1)}%` : `${cf.delta.toFixed(1)}%`}
                                            </span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* RIGHT COLUMN: GitHub Proof-of-Work Verifier */}
                <GitHubProofPanel
                    runGitHubVerify={runGitHubVerify}
                    githubInput={githubInput}
                    setGithubInput={setGithubInput}
                    ghLoading={ghLoading}
                    ghError={ghError}
                    ghResult={ghResult}
                    topLangLabels={topLangLabels}
                    baseSkills={baseSkills}
                    skillCrossCheck={skillCrossCheck}
                    handleDownloadProofReport={handleDownloadProofReport}
                    onAskCoach={onAskCoach}
                />
            </div>
        </div>
    );
};

export default WhatIfGitHubSimulator;