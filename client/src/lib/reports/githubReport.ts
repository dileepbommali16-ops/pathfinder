export interface ProofReportGitHubResult {
  username: string;
  name?: string;
  repoFullName?: string;
  publicRepos?: number;
  totalStars?: number;
  authenticityScore: number;
  isVerified: boolean;
  verdict: string;
}

export interface ProofReportCounterfactual {
  action: string;
  detail: string;
  newChance: number;
  delta: number;
}

export interface ProofReportParams {
  targetRole: string;
  dateStr: string;
  simLabel: string;
  liveChance: number;
  cgpa: number;
  coding: number;
  communication: number;
  internships: number;
  projectsCount: number;
  backlogs: number;
  ghResult: ProofReportGitHubResult | null;
  topLangLabels: string[];
  skillCrossCheck: {
    proven: string[];
    unproven: string[];
  };
  counterfactuals: ProofReportCounterfactual[];
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildPlacementProofReportHtml(params: ProofReportParams): string {
  const {
    targetRole,
    dateStr,
    simLabel,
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
  } = params;

  const ghSection = ghResult
    ? `
        <div class="card">
          <div class="eyebrow">GITHUB PROOF-OF-WORK AUDIT</div>
          <div class="row">
            <div>
              <h2>${escapeHtml(ghResult.repoFullName || ghResult.name || ghResult.username)}</h2>
              <p class="muted">@${escapeHtml(ghResult.username)} · ${ghResult.publicRepos ?? 0} public repos · ${ghResult.totalStars ?? 0} stars</p>
            </div>
            <div class="score-box">
              <div class="big">${ghResult.authenticityScore}/100</div>
              <div class="badge ${ghResult.isVerified ? "ok" : "warn"}">${ghResult.isVerified ? "PROOF VERIFIED" : "PROOF NEEDED"}</div>
            </div>
          </div>
          <p style="margin-top:10px;">${escapeHtml(ghResult.verdict)}</p>
          <p class="muted" style="margin-top:8px;"><strong>Detected Languages:</strong> ${escapeHtml(topLangLabels.join(", ") || "None")}</p>
          ${
            skillCrossCheck.proven.length > 0
              ? `<p style="margin-top:8px;"><strong>Proven in Public Code:</strong> ${escapeHtml(skillCrossCheck.proven.join(", "))}</p>`
              : ""
          }
          ${
            skillCrossCheck.unproven.length > 0
              ? `<p style="margin-top:4px;"><strong>Claimed on Resume (Pending Repo Evidence):</strong> ${escapeHtml(skillCrossCheck.unproven.join(", "))}</p>`
              : ""
          }
        </div>
      `
    : "";

  const cfSection =
    counterfactuals.length > 0
      ? `
        <div class="card">
          <div class="eyebrow">TOP ML SENSITIVITY ACTIONS (COUNTERFACTUAL ROI)</div>
          <ul>
            ${counterfactuals
              .slice(0, 4)
              .map(
                (cf) =>
                  `<li><strong>${escapeHtml(cf.action)}</strong> (${escapeHtml(cf.detail)}) → <strong>${cf.newChance.toFixed(1)}%</strong> (${cf.delta >= 0 ? "+" : ""}${cf.delta.toFixed(1)}%)</li>`
              )
              .join("")}
          </ul>
        </div>
      `
      : "";

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Pathfinder 2.0 — Verified Placement Proof Report</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; margin: 36px; line-height: 1.5; }
    .header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111827; padding-bottom: 14px; margin-bottom: 22px; }
    .brand { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
    .eyebrow { font-size: 10px; font-weight: 700; letter-spacing: 0.12em; color: #6B7280; margin-bottom: 6px; }
    .muted { color: #4B5563; font-size: 12px; margin: 0; }
    .card { border: 1px solid #E5E7EB; border-radius: 10px; padding: 16px 18px; margin-bottom: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
    .stat { background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 8px; padding: 10px 12px; }
    .stat-label { font-size: 11px; color: #6B7280; }
    .stat-val { font-size: 16px; font-weight: 700; margin-top: 2px; }
    .big { font-size: 28px; font-weight: 800; }
    .score-box { text-align: right; }
    .badge { display: inline-block; font-size: 10px; font-weight: 700; padding: 3px 8px; border-radius: 999px; margin-top: 4px; }
    .badge.ok { background: #DCFCE7; color: #166534; }
    .badge.warn { background: #FEF3C7; color: #92400E; }
    h2 { margin: 0 0 4px 0; font-size: 16px; }
    ul { margin: 8px 0 0 18px; padding: 0; font-size: 13px; }
    li { margin-bottom: 4px; }
    .footer { margin-top: 24px; font-size: 11px; color: #6B7280; border-top: 1px solid #E5E7EB; padding-top: 10px; display: flex; justify-content: space-between; }
    @media print { body { margin: 20px; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="eyebrow">AUTONOMOUS AI CAREER INTELLIGENCE</div>
      <div class="brand">Pathfinder 2.0 — Verified Placement Proof Report</div>
    </div>
    <div style="text-align:right;">
      <div class="muted"><strong>Target Role:</strong> ${escapeHtml(targetRole)}</div>
      <div class="muted"><strong>Generated:</strong> ${escapeHtml(dateStr)}</div>
    </div>
  </div>

  <div class="card">
    <div class="eyebrow">HYBRID RANDOM FOREST ML READINESS</div>
    <div class="row">
      <div>
        <h2>${escapeHtml(simLabel)}</h2>
        <p class="muted">Hybrid Model (120-estimator Random Forest + Evidence Rubric · Tier-1 Cutoff: 75%)</p>
      </div>
      <div class="score-box">
        <div class="big">${liveChance.toFixed(1)}%</div>
        <div class="badge ${liveChance >= 75 ? "ok" : "warn"}">${liveChance >= 75 ? "TIER-1 READY" : "BUILDING TOWARD 75%"}</div>
      </div>
    </div>
    <div class="grid">
      <div class="stat"><div class="stat-label">CGPA</div><div class="stat-val">${cgpa.toFixed(1)} / 10</div></div>
      <div class="stat"><div class="stat-label">Coding Index</div><div class="stat-val">${coding.toFixed(1)} / 10</div></div>
      <div class="stat"><div class="stat-label">Communication</div><div class="stat-val">${communication.toFixed(1)} / 10</div></div>
      <div class="stat"><div class="stat-label">Internships</div><div class="stat-val">${internships}</div></div>
      <div class="stat"><div class="stat-label">Deployed Projects</div><div class="stat-val">${projectsCount}</div></div>
      <div class="stat"><div class="stat-label">Active Backlogs</div><div class="stat-val">${backlogs}</div></div>
    </div>
  </div>

  ${ghSection}
  ${cfSection}

  <div class="footer">
    <span>Generated via Pathfinder 2.0 · https://pathfinder-client-fzom.vercel.app</span>
    <span>Random Forest + GitHub Proof Verification</span>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;
}
