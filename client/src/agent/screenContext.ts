/**
 * Builds the short "[Active Screen: ...]" note sent with each text turn in Direct Live mode.
 * The dashboard publishes the readiness score as `readinessChance` (older code read
 * `placementProbability`, which is never set, so DAS never saw the score).
 */
export function buildDirectScreenContextParts(ctx: Record<string, any> | null | undefined): string[] {
  if (!ctx || typeof ctx !== "object") return [];
  const parts: string[] = [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (ctx.activeTab) parts.push(`slide=${ctx.activeTab}`);
  const readiness = num(ctx.readinessChance) ?? num(ctx.placementProbability);
  if (readiness !== null) parts.push(`readiness=${readiness}%`);
  if (ctx.userName) parts.push(`user=${ctx.userName}`);
  if (ctx.branch) parts.push(`branch=${ctx.branch}`);
  if (num(ctx.cgpa) !== null) parts.push(`cgpa=${ctx.cgpa}`);
  if (num(ctx.backlogs) !== null) parts.push(`backlogs=${ctx.backlogs}`);
  if (num(ctx.internships) !== null) parts.push(`internships=${ctx.internships}`);
  if (num(ctx.coding) !== null) parts.push(`coding=${ctx.coding}/10`);
  if (num(ctx.projectsCount) !== null) parts.push(`projects=${ctx.projectsCount}`);
  if (ctx.targetRole) parts.push(`targetRole=${ctx.targetRole}`);
  if (num(ctx.githubVerifiedScore) !== null) parts.push(`githubAudit=${ctx.githubVerifiedScore}/100`);
  if (num(ctx.bestAts) !== null) parts.push(`bestATS=${ctx.bestAts}/100`);
  if (Array.isArray(ctx.priorities) && ctx.priorities.length) {
    parts.push(`topPriority=${String(ctx.priorities[0]).slice(0, 80)}`);
  }
  return parts;
}
