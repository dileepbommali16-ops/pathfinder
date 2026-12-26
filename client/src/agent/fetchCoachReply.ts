import { API_BASE, apiFetch, getSessionId, getToken } from "@/lib/apiClient";
import { getCareerAgentResponse } from "@/lib/careerAgent";
import { logDebug } from "@/lib/log";
import { getUserRole } from "@/lib/auth";

/** Text reply over REST (Edge first, then backend), with a local fallback answer. */
export const requestRestCoachReply = async (
  query: string,
  ctx: Record<string, any> = {},
  priorHistory: Array<{ role: "user" | "assistant"; content: string }> = []
): Promise<{ reply: string; source: "ai" | "fallback" }> => {
  let parsedProfile: any = {};
  const activeHonorific = getUserRole();
  try {
    const profileJson =
      typeof window !== "undefined"
        ? localStorage.getItem("pathfinder_profile_draft") ||
        localStorage.getItem("pathfinder_profile")
        : null;
    parsedProfile = profileJson ? JSON.parse(profileJson) : {};
    const payload = {
      message: query,
      history: priorHistory,
      profile: {
        cgpa: ctx.cgpa ?? parsedProfile.cgpa ?? 0,
        backlogs: ctx.backlogs ?? parsedProfile.backlogs ?? parsedProfile.activeBacklogs ?? 0,
        internships: ctx.internships ?? parsedProfile.internships ?? 0,
        communication: ctx.communicationRating ?? parsedProfile.communication ?? 0,
        coding: ctx.codingConfidence ?? parsedProfile.coding ?? 0,
        target_role: ctx.targetRole ?? parsedProfile.targetRole ?? "",
        target_tier: parsedProfile.targetTier ?? "",
        branch: ctx.candidateBranch ?? ctx.branch ?? parsedProfile.branch ?? "",
      },
      active_tab: ctx.activeTab || "overview",
      page_context: {
        ...ctx,
        honorific: activeHonorific,
        userEmail: ctx.userEmail || (typeof window !== "undefined" ? localStorage.getItem("userEmail") || "" : ""),
        userName: ctx.userName || (typeof window !== "undefined" ? localStorage.getItem("userName") || "" : ""),
      },
    };

    const tryChatEndpoint = async (
      url: string,
      timeoutMs: number
    ): Promise<{ reply: string; source: "ai" | "fallback" } | null> => {
      const controller = new AbortController();
      const abortId = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const bearerToken = getToken();
        const resp = await apiFetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-ID": getSessionId(),
            ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
          },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.reply && typeof data.reply === "string" && data.reply.trim()) {
            const replySource: "ai" | "fallback" =
              data.source === "fallback" || data.fallback === true ? "fallback" : "ai";
            return { reply: data.reply.trim(), source: replySource };
          }
        }
      } catch {
        // Try next tier
      } finally {
        window.clearTimeout(abortId);
      }
      return null;
    };

    const canUseSameOriginEdge =
      typeof window !== "undefined" &&
      !Boolean((import.meta as any).env?.DEV) &&
      Boolean(
        window.location?.hostname &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      );

    const endpoints = [
      ...(canUseSameOriginEdge ? [{ url: "/api/edge-chat", timeoutMs: 10500 }] : []),
      { url: `${API_BASE}/api/chat`, timeoutMs: 8000 },
    ];

    for (const ep of endpoints) {
      const res = await tryChatEndpoint(ep.url, ep.timeoutMs);
      if (res) return res;
    }
  } catch (err) { logDebug("AgentLayout", err); }
  return {
    reply: getCareerAgentResponse(query, priorHistory, parsedProfile, activeHonorific),
    source: "fallback",
  };
};
