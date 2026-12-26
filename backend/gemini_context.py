"""Project and slide context text used to build Gemini prompts."""

from typing import Optional, Dict, Any, List
from backend.data_service import (
    get_projects
)
from backend.system_instruction import (
    SYSTEM_INSTRUCTION,  # noqa: F401
)
from backend.text_match import (
    _GREETING_QUERY_PREFIX,  # noqa: F401
    _matches_exact_query,  # noqa: F401
)
from backend.identity import (
    _is_guest_identity,  # noqa: F401
    _GUEST_NON_NAMES,  # noqa: F401
    _extract_remembered_guest_name,  # noqa: F401
    VERIFIED_OWNER_CTX_KEY,  # noqa: F401
    _resolve_verified_honorific,  # noqa: F401
)
from backend.fallback_reply import (
    _calculate_similarity,  # noqa: F401
    generate_smart_fallback_reply,  # noqa: F401
)


def get_detailed_project_context(
    query: str,
    history: Optional[List[Any]] = None,
    page_context: Optional[Dict[str, Any]] = None
) -> str:
    """Finds matching project from catalog and injects deep architectural details."""
    projects = get_projects()
    clean_q = (query or "").lower()
    card_ctx = str(page_context.get("cardContext", "") if page_context else "").lower()
    proj_title_ctx = str(page_context.get("projectTitle", "") if page_context else "").lower()

    matched = []
    for p in projects:
        pid = p.get("id", "").lower()
        title = p.get("title", "").lower()
        if pid in clean_q or (len(title) > 6 and title in clean_q) or pid in card_ctx or (len(title) > 6 and title in proj_title_ctx):
            matched.append(p)
            break

    if not matched:
        # Check domain/keyword hints in query
        keywords = [
            ("job queue", "proj-sde-1"),
            ("rate limiter", "proj-sde-1"),
            ("collaborative code", "proj-fullstack-1"),
            ("crdt", "proj-fullstack-1"),
            ("canvas studio", "proj-fullstack-1"),
            ("regulatory document", "proj-ai-1"),
            ("rag", "proj-ai-1"),
            ("market data lake", "proj-data-1"),
            ("stream processing", "proj-data-1"),
            ("gitops", "proj-devops-1"),
            ("canary", "proj-devops-1"),
            ("industrial edge", "proj-embedded-1"),
            ("anomaly node", "proj-embedded-1"),
            ("bitcoin", "pf-ind-146-bitcoin-forensics"),
            ("crypto", "pf-ind-146-bitcoin-forensics"),
            ("radio files", "pf-ind-147-rf-signal-analysis"),
            (".iq", "pf-ind-147-rf-signal-analysis"),
            ("network attack", "pf-ind-153-network-attack-forecasting"),
            ("drone 3d", "pf-ind-158-drone-3d-model-generator"),
            ("industrial fires", "pf-ind-162-nasa-fire-detection"),
            ("firms", "pf-ind-162-nasa-fire-detection"),
            ("satquery", "pf-ind-167-satquery-ai-assistant"),
            ("dead reckoning", "pf-ind-168-dead-reckoning-navigation"),
            ("gnss", "pf-ind-168-dead-reckoning-navigation"),
            ("workbench", "pf-ind-117-sovereign-ai-workbench"),
            ("fleet coordination", "pf-ind-123-edge-ai-fleet-coordination"),
            ("anpr", "pf-ind-127-citywide-anpr-tracking"),
            ("warehouse robot", "pf-ind-112-amr-warehouse-robot"),
            ("exoskeleton", "pf-ind-113-robotic-exoskeleton"),
            ("dosimeter", "pf-ind-118-h2s-dosimeter-wristband"),
            ("h2s", "pf-ind-118-h2s-dosimeter-wristband"),
            ("solar hybrid spinning", "pf-ind-020-solar-hybrid-spinning"),
            ("solar spinning", "pf-ind-020-solar-hybrid-spinning"),
            ("drying", "pf-ind-022-solar-drying-vacuum-pack"),
            ("mine subsidence", "pf-ind-025-mine-subsidence-warning"),
            ("narcotics", "pf-ind-026-narcotics-explosives-sniffer"),
            ("graphrag", "pf-rag-graphrag-pipeline"),
            ("leiden", "pf-rag-graphrag-pipeline"),
            ("agentic rag", "pf-rag-agentic-multidoc"),
            ("financial rag", "pf-rag-agentic-multidoc"),
            ("sovereign rag", "pf-rag-local-sovereign"),
            ("air-gapped rag", "pf-rag-local-sovereign"),
            ("colpali", "pf-rag-multimodal-colpali"),
            ("multimodal rag", "pf-rag-multimodal-colpali"),
            ("indic rag", "pf-rag-multilingual-vernacular"),
            ("multilingual rag", "pf-rag-multilingual-vernacular")
        ]
        for kw, target_id in keywords:
            if kw in clean_q:
                target_p = next((proj for proj in projects if proj.get("id") == target_id), None)
                if target_p:
                    matched.append(target_p)
                    break

    if matched:
        p = matched[0]
        feats = "\n".join(f"  - {f}" for f in p.get("features", []))
        return (
            f"\nMATCHED PROJECT SPECIFICATION FROM CATALOG ({p.get('title')}):\n"
            f"- Project ID: {p.get('id')}\n"
            f"- Full Title: {p.get('title')}\n"
            f"- Difficulty: {p.get('difficulty')}\n"
            f"- Domain: {p.get('domain')}\n"
            f"- Tech Stack: {', '.join(p.get('techStack', []))}\n"
            f"- Overview: {p.get('overview')}\n"
            f"- Architecture Summary: {p.get('architectureSummary')}\n"
            f"- Key Implementation Features:\n{feats}\n"
            f"- Resume Impact: {p.get('resumeBullet')}\n"
        )
    return ""
