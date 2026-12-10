-- ============================================================================
-- Pathfinder 2.0: Unified RAG Vector Store (28 Flagship Blueprints + 972 Placements)
-- Database: Supabase PostgreSQL with pgvector
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Unified Knowledge Embeddings Table (28 Project Blueprints + 972 Placement Records)
CREATE TABLE IF NOT EXISTS public.pathfinder_knowledge_embeddings (
    id TEXT PRIMARY KEY,
    doc_type TEXT NOT NULL CHECK (doc_type IN ('blueprint', 'placement_record', 'placement_cohort')),
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    branch TEXT DEFAULT 'ALL',
    skill_category TEXT DEFAULT 'General',
    content TEXT NOT NULL,
    metadata JSONB DEFAULT '{}'::jsonb,
    embedding vector(384) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pathfinder_rag_doc_type
    ON public.pathfinder_knowledge_embeddings (doc_type);

CREATE INDEX IF NOT EXISTS idx_pathfinder_rag_branch
    ON public.pathfinder_knowledge_embeddings (branch);

CREATE INDEX IF NOT EXISTS idx_pathfinder_rag_skill
    ON public.pathfinder_knowledge_embeddings (skill_category);

CREATE INDEX IF NOT EXISTS idx_pathfinder_rag_embedding_hnsw
    ON public.pathfinder_knowledge_embeddings
    USING hnsw (embedding vector_cosine_ops);

CREATE OR REPLACE FUNCTION public.match_pathfinder_knowledge(
    query_embedding vector(384),
    match_count int DEFAULT 3,
    filter_doc_type text DEFAULT NULL,
    filter_branch text DEFAULT NULL,
    filter_skill_category text DEFAULT NULL
)
RETURNS TABLE (
    id text,
    doc_type text,
    source_id text,
    title text,
    branch text,
    skill_category text,
    content text,
    metadata jsonb,
    similarity float
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        pke.id,
        pke.doc_type,
        pke.source_id,
        pke.title,
        pke.branch,
        pke.skill_category,
        pke.content,
        pke.metadata,
        1 - (pke.embedding <=> query_embedding) AS similarity
    FROM public.pathfinder_knowledge_embeddings pke
    WHERE
        (filter_doc_type IS NULL OR pke.doc_type = filter_doc_type)
        AND (filter_branch IS NULL OR pke.branch = filter_branch OR pke.branch = 'ALL')
        AND (filter_skill_category IS NULL OR pke.skill_category = filter_skill_category)
    ORDER BY pke.embedding <=> query_embedding
    LIMIT GREATEST(1, LEAST(match_count, 20));
$$;

ALTER TABLE public.pathfinder_knowledge_embeddings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can read pathfinder knowledge" ON public.pathfinder_knowledge_embeddings;
CREATE POLICY "Authenticated users can read pathfinder knowledge"
    ON public.pathfinder_knowledge_embeddings
    FOR SELECT
    TO authenticated
    USING (true);

COMMENT ON TABLE public.pathfinder_knowledge_embeddings IS
    'Unified deterministic 384-dimension feature-hash RAG store for 28 project blueprints and 972 synthetic placement records.';

COMMENT ON FUNCTION public.match_pathfinder_knowledge IS
    'Returns top-K HNSW cosine matches for Gemini system-prompt grounding; defaults to top 3.';
