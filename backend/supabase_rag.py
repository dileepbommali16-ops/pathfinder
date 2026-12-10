"""
Pathfinder 2.0 - Supabase pgvector RAG Engine (28 Flagship Blueprints + 972 Placements)
- Generates deterministic 384-dimensional normalized feature-hash embeddings for all
  28 project blueprints and 972-record synthetic placement dataset.
- Syncs/queries Supabase `pathfinder_knowledge_embeddings` via `match_pathfinder_knowledge` RPC.
- Provides an in-memory cosine-similarity fallback and enforces a strict
  < 2000 token Gemini system prompt with only the top 3 search matches injected.
"""

import csv
import hashlib
import json
import logging
import math
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

logger = logging.getLogger("pathfinder.supabase_rag")

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
PROJECTS_PATH = DATA_DIR / "projects.json"
PLACEMENTS_PATH = DATA_DIR / "placement_records.csv"
DAS_SYSTEM_PROMPT_PATH = Path(__file__).resolve().parent / "agent" / "das_ai_system.txt"

EMBEDDING_DIM = 384
EMBEDDING_ALGO = "sha512-v1"
MAX_SYSTEM_PROMPT_TOKENS = 2000

_CORPUS_CACHE: List[Dict[str, Any]] = []


def tokenize(text: str) -> List[str]:
    return re.findall(r"[a-z0-9+#.-]+", (text or "").lower())


def compute_embedding_384(text: str) -> List[float]:
    """Compute a deterministic, normalized, 384-dimensional feature-hash vector."""
    vector = [0.0] * EMBEDDING_DIM
    for token in tokenize(text):
        digest = hashlib.sha512(token.encode("utf-8")).digest()
        for offset in range(0, len(digest), 4):
            chunk = digest[offset:offset + 4]
            if len(chunk) < 4:
                continue
            value = int.from_bytes(chunk, byteorder="big", signed=False)
            index = value % EMBEDDING_DIM
            sign = 1.0 if (value >> 1) & 1 else -1.0
            vector[index] += sign

    magnitude = math.sqrt(sum(value * value for value in vector))
    if magnitude <= 0:
        return vector
    return [value / magnitude for value in vector]


def _cosine_similarity(left: List[float], right: List[float]) -> float:
    return float(sum(a * b for a, b in zip(left, right)))


def load_knowledge_corpus(force_reload: bool = False) -> List[Dict[str, Any]]:
    global _CORPUS_CACHE
    if _CORPUS_CACHE and not force_reload:
        return _CORPUS_CACHE

    corpus: List[Dict[str, Any]] = []
    if PROJECTS_PATH.exists():
        raw_projects = json.loads(PROJECTS_PATH.read_text(encoding="utf-8"))
        projects = raw_projects if isinstance(raw_projects, list) else raw_projects.get("projects", [])
        for project in projects:
            title = str(project.get("title") or project.get("name") or "Project Blueprint")
            content = json.dumps(project, ensure_ascii=False, sort_keys=True)
            corpus.append({
                "id": f"blueprint:{project.get('id', title)}",
                "doc_type": "blueprint",
                "source_id": str(project.get("id") or title),
                "title": title,
                "branch": str(project.get("branch") or "ALL"),
                "skill_category": str(project.get("category") or project.get("domain") or "General"),
                "content": content,
                "metadata": project,
                "embedding": compute_embedding_384(f"{title} {content}"),
            })

    if PLACEMENTS_PATH.exists():
        with PLACEMENTS_PATH.open("r", encoding="utf-8", newline="") as handle:
            for index, row in enumerate(csv.DictReader(handle), start=1):
                title = f"Synthetic placement record {index}"
                content = " ".join(f"{key}: {value}" for key, value in row.items())
                corpus.append({
                    "id": f"placement:{index}",
                    "doc_type": "placement_record",
                    "source_id": str(index),
                    "title": title,
                    "branch": str(row.get("branch") or "ALL"),
                    "skill_category": str(row.get("skill") or row.get("skill_domain") or "General"),
                    "content": content,
                    "metadata": row,
                    "embedding": compute_embedding_384(content),
                })

    _CORPUS_CACHE = corpus
    return _CORPUS_CACHE


def search_knowledge(query: str, top_k: int = 3, filters: Optional[Dict[str, str]] = None) -> List[Dict[str, Any]]:
    """Search Supabase first, then fall back to deterministic in-memory cosine similarity."""
    query_embedding = compute_embedding_384(query)
    filters = filters or {}
    remote_results = _search_supabase(query_embedding, top_k, filters)
    if remote_results:
        return remote_results[:top_k]

    matches: List[Dict[str, Any]] = []
    for document in load_knowledge_corpus():
        if filters.get("doc_type") and document.get("doc_type") != filters["doc_type"]:
            continue
        if filters.get("branch") and document.get("branch") not in {filters["branch"], "ALL"}:
            continue
        score = _cosine_similarity(query_embedding, document.get("embedding", []))
        matches.append({**document, "similarity": score})

    return sorted(matches, key=lambda item: item.get("similarity", 0.0), reverse=True)[:top_k]


def _search_supabase(query_embedding: List[float], top_k: int, filters: Dict[str, str]) -> List[Dict[str, Any]]:
    supabase_url = (os.getenv("SUPABASE_URL") or "").rstrip("/")
    supabase_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or ""
    if not supabase_url or not supabase_key:
        return []

    payload = {
        "query_embedding": query_embedding,
        "match_count": top_k,
        "filter_doc_type": filters.get("doc_type"),
        "filter_branch": filters.get("branch"),
        "filter_skill_category": filters.get("skill_category"),
    }
    headers = {
        "apikey": supabase_key,
        "Authorization": f"Bearer {supabase_key}",
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(timeout=2.0) as client:
            response = client.post(
                f"{supabase_url}/rest/v1/rpc/match_pathfinder_knowledge",
                json=payload,
                headers=headers,
            )
            response.raise_for_status()
            result = response.json()
            return result if isinstance(result, list) else []
    except Exception as exc:
        logger.debug("Supabase RAG query unavailable; using in-memory fallback: %s", exc)
        return []


def sync_knowledge_to_supabase() -> Dict[str, Any]:
    """Upsert the local knowledge corpus into Supabase in bounded batches."""
    supabase_url = (os.getenv("SUPABASE_URL") or "").rstrip("/")
    supabase_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or ""
    if not supabase_url or not supabase_key:
        return {"status": "skipped", "reason": "Supabase is not configured"}

    headers = {
        "apikey": supabase_key,
        "Authorization": f"Bearer {supabase_key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    corpus = load_knowledge_corpus(force_reload=True)
    uploaded = 0
    try:
        with httpx.Client(timeout=20.0) as client:
            for start in range(0, len(corpus), 100):
                batch = []
                for document in corpus[start:start + 100]:
                    batch.append({
                        key: value for key, value in document.items()
                        if key in {
                            "id", "doc_type", "source_id", "title", "branch",
                            "skill_category", "content", "metadata", "embedding"
                        }
                    })
                response = client.post(
                    f"{supabase_url}/rest/v1/pathfinder_knowledge_embeddings?on_conflict=id",
                    json=batch,
                    headers=headers,
                )
                response.raise_for_status()
                uploaded += len(batch)
        return {"status": "synced", "records": uploaded, "embedding_algorithm": EMBEDDING_ALGO}
    except Exception as exc:
        logger.warning("Supabase RAG sync failed: %s", exc)
        return {"status": "failed", "records": uploaded, "error": str(exc)}


def _trim_to_token_budget(text: str, max_tokens: int = MAX_SYSTEM_PROMPT_TOKENS) -> str:
    words = (text or "").split()
    approximate_word_limit = max(100, int(max_tokens * 0.72))
    if len(words) <= approximate_word_limit:
        return text
    return " ".join(words[:approximate_word_limit])


def build_rag_system_prompt(query: str, base_prompt: str = "", filters: Optional[Dict[str, str]] = None) -> str:
    """Build a Gemini system prompt using only the top three retrieved knowledge matches."""
    matches = search_knowledge(query, top_k=3, filters=filters)
    rag_sections = []
    for index, match in enumerate(matches, start=1):
        content = str(match.get("content") or "")
        rag_sections.append(
            f"MATCH {index}: {match.get('title', 'Knowledge')}\n{content[:3000]}"
        )

    if not base_prompt and DAS_SYSTEM_PROMPT_PATH.exists():
        base_prompt = DAS_SYSTEM_PROMPT_PATH.read_text(encoding="utf-8")

    rag_context = "\n\n".join(rag_sections) or "No matching Pathfinder knowledge was found."
    prompt = base_prompt.replace("{rag_top_3}", rag_context) if "{rag_top_3}" in base_prompt else (
        f"{base_prompt}\n\nTOP 3 PATHFINDER KNOWLEDGE MATCHES:\n{rag_context}"
    )
    return _trim_to_token_budget(prompt)
