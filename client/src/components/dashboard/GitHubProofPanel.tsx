import React, { type Dispatch, type FormEvent, type SetStateAction } from "react";
import type { GitHubVerifyResponse } from "./simulatorHelpers";
import { Star, Check, Circle, AlertCircle } from "lucide-react";

interface GitHubProofPanelProps {
  runGitHubVerify: (e?: FormEvent<Element> | undefined) => Promise<void>;
  githubInput: string;
  setGithubInput: Dispatch<SetStateAction<string>>;
  ghLoading: boolean;
  ghError: string;
  ghResult: GitHubVerifyResponse | null;
  topLangLabels: string[];
  baseSkills: string[];
  skillCrossCheck: { proven: string[]; unproven: string[]; };
  handleDownloadProofReport: () => void;
  onAskCoach: ((prompt: string) => void) | undefined;
}

/** Right column of the simulator: GitHub proof-of-work verifier. */
export function GitHubProofPanel({
  runGitHubVerify,
  githubInput,
  setGithubInput,
  ghLoading,
  ghError,
  ghResult,
  topLangLabels,
  baseSkills,
  skillCrossCheck,
  handleDownloadProofReport,
  onAskCoach,
}: GitHubProofPanelProps) {
  return (
    <div id="github-proof-audit" className="pf-titanium-card space-y-5 rounded-2xl border border-white/[0.08] bg-[#09090B]/90 p-6 backdrop-blur-md lg:col-span-5">
                    <div>
                        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#8A8A92]">
                            Anti-Fake-Resume Proof Check
                        </p>
                        <h3 className="mt-1.5 text-lg font-semibold text-[#FAFAFA]">
                            GitHub Proof-of-Work Verifier
                        </h3>
                        <p className="mt-1 text-xs text-[#A1A1AA]">
                            Paste any GitHub username or repository URL to audit real code signals and cross-check
                            claimed resume skills. Verified scores feed directly into your ML simulation.
                        </p>
                    </div>

                    <form onSubmit={runGitHubVerify} className="flex gap-2">
                        <input
                            id="github-proof-username"
                            name="githubProofUsername"
                            aria-label="GitHub username or repository URL"
                            type="text"
                            value={githubInput}
                            onChange={(e) => setGithubInput(e.target.value)}
                            placeholder="e.g. octocat or repo URL"
                            className="w-full rounded-xl border border-white/[0.12] bg-black/60 px-3.5 py-2.5 text-xs text-[#FAFAFA] placeholder-[#A1A1AA] focus:border-white/35 focus:outline-none"
                        />
                        <button
                            type="submit"
                            disabled={ghLoading}
                            className="shrink-0 rounded-xl bg-[#FAFAFA] px-4 py-2.5 text-xs font-semibold text-[#09090B] transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                            {ghLoading ? "Auditing..." : "Verify"}
                        </button>
                    </form>

                    {ghError && (
                        <p className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                            {ghError}
                        </p>
                    )}

                    {ghResult ? (
                        <div className="space-y-4">
                            {/* Score & Verdict Card */}
                            <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                                <div className="flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-3">
                                        {ghResult.avatarUrl && (
                                            <img
                                                src={ghResult.avatarUrl}
                                                alt={ghResult.username}
                                                className="h-10 w-10 rounded-full border border-white/15"
                                            />
                                        )}
                                        <div>
                                            <p className="text-sm font-semibold text-[#FAFAFA]">
                                                {ghResult.repoFullName || ghResult.name || ghResult.username}
                                            </p>
                                            <p className="inline-flex items-center gap-1 font-mono text-[11px] text-[#8A8A92] tabular-nums">
                                                <span>@{ghResult.username} · {ghResult.publicRepos ?? 0} repos ·</span>
                                                <Star className="h-3 w-3 text-[#D4D4D8]" />
                                                <span>{ghResult.totalStars ?? 0}</span>
                                            </p>
                                        </div>
                                    </div>
                                    <div className="text-right">
                                        <span className="text-2xl font-semibold tabular-nums text-[#FAFAFA]">
                                            {ghResult.authenticityScore}
                                        </span>
                                        <span className="text-xs text-[#8A8A92]">/100</span>
                                        <div>
                                            <span
                                                className={`inline-block rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${ghResult.isVerified
                                                    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
                                                    : "border-amber-500/25 bg-amber-500/10 text-amber-300"
                                                    }`}
                                            >
                                                {ghResult.isVerified ? "PROOF VERIFIED" : "PROOF NEEDED"}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                                <p className="mt-3 text-xs leading-relaxed text-[#D4D4D8]">{ghResult.verdict}</p>

                                {topLangLabels.length > 0 && (
                                    <div className="mt-3 flex flex-wrap gap-1.5">
                                        {topLangLabels.map((label, idx) => (
                                            <span
                                                key={`${label}-${idx}`}
                                                className="rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[#D4D4D8]"
                                            >
                                                {label}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Repo Engineering Signals */}
                            {ghResult.repoMetrics && (
                                <div className="grid grid-cols-2 gap-2 text-xs">
                                    {[
                                        { label: "Tests Detected", ok: Boolean(ghResult.repoMetrics.hasTests) },
                                        { label: "Dockerized", ok: Boolean(ghResult.repoMetrics.hasDocker) },
                                        { label: "CI/CD Pipeline", ok: Boolean(ghResult.repoMetrics.hasCi) },
                                        {
                                            label: `Commits (${ghResult.repoMetrics.commitsSampled ?? 0})`,
                                            ok: (ghResult.repoMetrics.commitsSampled ?? 0) >= 5,
                                        },
                                    ].map((sig) => (
                                        <div
                                            key={sig.label}
                                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-mono text-[11px] ${sig.ok
                                                ? "border-white/20 bg-white/[0.06] text-[#FAFAFA]"
                                                : "border-white/[0.06] bg-white/[0.02] text-[#8A8A92]"
                                                }`}
                                        >
                                            {sig.ok ? (
                                                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                                            ) : (
                                                <Circle className="h-3 w-3 shrink-0 text-[#A1A1AA]" />
                                            )}
                                            <span>{sig.label}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Resume vs. GitHub Skill Cross-Check */}
                            {baseSkills.length > 0 && (
                                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                                    <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#8A8A92]">
                                        Resume vs. GitHub Code Audit
                                    </p>
                                    {skillCrossCheck.proven.length > 0 && (
                                        <div>
                                            <p className="mb-1.5 text-[11px] font-medium text-emerald-300">
                                                Proven in Public Code ({skillCrossCheck.proven.length})
                                            </p>
                                            <div className="flex flex-wrap gap-1.5">
                                                {skillCrossCheck.proven.map((s) => (
                                                    <span
                                                        key={s}
                                                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300"
                                                    >
                                                        <Check className="h-3 w-3" />
                                                        <span>{s}</span>
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {skillCrossCheck.unproven.length > 0 && (
                                        <div>
                                            <p className="mb-1.5 text-[11px] font-medium text-amber-300">
                                                Claimed on Resume — No Repo Evidence Yet ({skillCrossCheck.unproven.length})
                                            </p>
                                            <div className="flex flex-wrap gap-1.5">
                                                {skillCrossCheck.unproven.map((s) => (
                                                    <span
                                                        key={s}
                                                        className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300"
                                                    >
                                                        <AlertCircle className="h-3 w-3" />
                                                        <span>{s}</span>
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            <div className="flex flex-col gap-2">
                                <button
                                    type="button"
                                    onClick={handleDownloadProofReport}
                                    className="w-full rounded-xl bg-[#FAFAFA] px-4 py-2.5 text-xs font-semibold text-[#09090B] transition-opacity hover:opacity-90"
                                >
                                    Download Verified Proof Report (PDF)
                                </button>
                                {onAskCoach && (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onAskCoach(
                                                `Grill me like an SDE-1 interviewer on my GitHub ${ghResult.repoFullName || ghResult.username
                                                } (Authenticity ${ghResult.authenticityScore}/100, languages: ${topLangLabels.join(
                                                    ", "
                                                )}). Ask 1 tough architecture question first.`
                                            )
                                        }
                                        className="w-full rounded-xl border border-white/[0.14] bg-white/[0.05] px-4 py-2.5 text-xs font-semibold text-[#FAFAFA] transition-colors hover:border-white/30 hover:bg-white/[0.1]"
                                    >
                                        Grill Me on This Repo (AI Coach)
                                    </button>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="rounded-xl border border-dashed border-white/[0.12] bg-white/[0.02] p-6 text-center">
                            <p className="text-xs font-medium text-[#D4D4D8]">
                                Ready to verify live GitHub repositories
                            </p>
                            <p className="mt-1 text-[11px] text-[#8A8A92]">
                                Try entering <span className="font-mono text-[#FAFAFA]">octocat</span> or a full
                                repository URL to test live code authenticity scoring.
                            </p>
                        </div>
                    )}
                </div>
  );
}
