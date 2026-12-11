from typing import List, Optional, Dict, Any, Union
from pydantic import BaseModel, Field, ConfigDict, model_validator


_PROFILE_CAMEL_TO_SNAKE = {
    "userId": "user_id",
    "fullName": "full_name",
    "currentYear": "current_year",
    "currentSemester": "current_semester",
    "tenthPercentage": "tenth_percentage",
    "twelfthPercentage": "twelfth_percentage",
    "cgpaFormulaMultiplier": "cgpa_formula_multiplier",
    "semesterCgpas": "semester_cgpas",
    "activeBacklogs": "active_backlogs",
    "historyBacklogs": "history_backlogs",
    "historyOfBacklogs": "history_backlogs",
    "technicalSkills": "technical_skills",
    "programmingLanguages": "programming_languages",
    "projectsCount": "projects_count",
    "codingProfiles": "coding_profiles",
    "targetRole": "target_role",
    "targetDomain": "target_domain",
    "preferredLocation": "preferred_location",
    "expectedPackage": "expected_package",
    "preferredCompanyType": "preferred_company_type",
    "targetTier": "target_tier",
    "graduationYear": "graduation_year",
    "onboardingCompleted": "onboarding_completed",
    "wizardStep": "wizard_step",
}


class StudentProfile(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    @model_validator(mode="before")
    @classmethod
    def _sync_camel_and_snake_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        normalized = dict(data)
        for camel, snake in _PROFILE_CAMEL_TO_SNAKE.items():
            if camel in normalized and normalized[camel] is not None:
                # Prefer truthy completion / non-placeholder names / richer values when snake had default
                c_val = normalized[camel]
                if snake not in normalized or normalized[snake] is None:
                    normalized[snake] = c_val
                elif snake == "onboarding_completed" and bool(c_val):
                    normalized[snake] = True
                elif snake == "full_name" and str(normalized[snake]).strip() in ("", "Student Candidate"):
                    normalized[snake] = c_val
                elif snake in ("technical_skills", "projects_count", "tenth_percentage", "twelfth_percentage", "active_backlogs", "wizard_step"):
                    normalized[snake] = c_val
        if "skills" in normalized and isinstance(normalized["skills"], list) and len(normalized["skills"]) > 0:
            if not normalized.get("technical_skills"):
                normalized["technical_skills"] = normalized["skills"]
        if normalized.get("technical_skills") and not normalized.get("skills"):
            normalized["skills"] = normalized["technical_skills"]
        if "languages" in normalized and isinstance(normalized["languages"], list) and len(normalized["languages"]) > 0:
            if not normalized.get("programming_languages"):
                normalized["programming_languages"] = normalized["languages"]
        if normalized.get("programming_languages") and not normalized.get("languages"):
            normalized["languages"] = normalized["programming_languages"]
        return normalized

    # Identification
    user_id: Optional[str] = Field(default=None, max_length=64)

    # Step 1: Basic Details
    email: Optional[str] = Field(default=None, max_length=128)
    full_name: Optional[str] = Field(default="Student Candidate", max_length=100)
    college: Optional[str] = Field(default="Engineering Institute", max_length=120)
    branch: Optional[str] = Field(default="CSE", max_length=50)
    course: Optional[str] = Field(default="B.Tech", max_length=50)
    current_year: Optional[Union[int, str]] = 4
    current_semester: Optional[Union[int, str]] = 7

    # Step 2: Academic Details
    tenth_percentage: Optional[float] = Field(default=85.0, ge=0.0, le=100.0)
    twelfth_percentage: Optional[float] = Field(default=82.0, ge=0.0, le=100.0)
    cgpa: float = Field(default=7.8, ge=0.0, le=10.0)
    percentage: Optional[float] = Field(default=74.1, ge=0.0, le=100.0)
    cgpa_formula_multiplier: Optional[float] = Field(default=9.5, ge=5.0, le=15.0)
    semester_cgpas: Optional[List[float]] = Field(default_factory=list)
    active_backlogs: Union[float, int] = Field(default=0, ge=0, le=50)
    history_backlogs: Union[float, int] = Field(default=0, ge=0, le=50)
    backlogs: Union[float, int] = Field(default=0, ge=0, le=50)  # alias for active_backlogs

    # Step 3: Skills & Experience
    technical_skills: Optional[List[str]] = Field(default_factory=lambda: ["Python", "SQL", "Data Structures"])
    tools: Optional[List[str]] = Field(default_factory=lambda: ["Git", "Docker", "VS Code"])
    programming_languages: Optional[List[str]] = Field(default_factory=lambda: ["Python", "Java", "SQL"])
    projects_count: Union[float, int] = Field(default=2, ge=0, le=100)
    internships: Union[float, int] = Field(default=1, ge=0, le=50)
    certifications: Optional[List[str]] = Field(default_factory=list)
    coding_profiles: Optional[Dict[str, str]] = Field(default_factory=dict)
    coding: Union[float, int] = Field(default=7, ge=0, le=10)
    communication: Union[float, int] = Field(default=7, ge=0, le=10)

    # Step 4: Career Goals
    target_role: Optional[str] = Field(default="Software Development Engineer (SDE)", max_length=120)
    target_domain: Optional[str] = Field(default="Full-Stack & Cloud Systems", max_length=120)
    preferred_location: Optional[str] = Field(default="Bangalore / Hyderabad", max_length=120)
    expected_package: Optional[str] = Field(default="10 - 15 LPA", max_length=60)
    preferred_company_type: Optional[str] = Field(default="Product Companies / Tier-1 MNCs", max_length=120)
    target_tier: Optional[str] = Field(default="Product Companies / Tier-1 MNCs", max_length=120)
    graduation_year: Optional[int] = Field(default=2026, ge=2000, le=2100)

    # Onboarding Status & Saved Progress
    onboarding_completed: bool = False
    wizard_step: int = Field(default=1, ge=1, le=5)


class ReadinessAuditResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    chance: float
    label: str
    tone: str
    overall_percentage: float
    cgpa: float
    conversion_formula: str
    strengths: List[str]
    gaps: List[str]
    recommended_skills: List[str]
    breakdown: Dict[str, float]
    cohort_comparison: Dict[str, Any]
    next_steps: List[str]
    is_estimated: Optional[bool] = False
    data_source: Optional[str] = "Random Forest ML Engine"


class PredictionResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    chance: float
    label: str
    tone: str  # "strong" | "steady" | "focus"
    strengths: List[str]
    priorities: List[str]
    breakdown: Dict[str, float]
    is_estimated: Optional[bool] = False
    data_source: Optional[str] = "Random Forest ML Engine"


class Roadmap(BaseModel):
    headline: str
    skill_gaps: List[str]
    weekly_actions: List[str]


class CohortInsight(BaseModel):
    headline: str
    summary: str
    actions: List[str]


class ScoreBreakdown(BaseModel):
    model_config = ConfigDict(extra="ignore")

    keywords: int = Field(default=0, ge=0, le=100)
    structure: int = Field(default=0, ge=0, le=100)
    impact: int = Field(default=0, ge=0, le=100)
    skills_match: int = Field(default=0, ge=0, le=100)
    projects: int = Field(default=0, ge=0, le=100)
    education: int = Field(default=0, ge=0, le=100)
    formatting: int = Field(default=0, ge=0, le=100)


class BulletRewriteItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    before: str = ""
    after: str = ""
    reason: str = ""


class CompanyMatchItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    company: str
    cutoff_score: int = Field(default=80, ge=0, le=100)
    match_score: int = Field(default=0, ge=0, le=100)
    verdict: str = ""
    matched_keywords: List[str] = Field(default_factory=list)
    missing_keywords: List[str] = Field(default_factory=list)


class ResumeFeedback(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    score: int = Field(default=42, ge=0, le=100)
    recruiter_readiness_tier: str = Field(default="Major Overhaul Needed")
    verdict: str = Field(default="Honest Senior Hiring Manager & Deloitte ATS Review")
    manager_critique: str = Field(default="")
    breakdown: ScoreBreakdown = Field(default_factory=ScoreBreakdown)
    detected_skills: List[str] = Field(default_factory=list)
    detected_projects: List[str] = Field(default_factory=list)
    strengths: List[str] = Field(default_factory=list)
    improvements: List[str] = Field(default_factory=list)
    missing_skills: List[str] = Field(default_factory=list)
    recommended_certifications: List[str] = Field(default_factory=list)
    project_upgrade_plan: List[str] = Field(default_factory=list)
    ats_keywords: List[str] = Field(default_factory=list)
    missing_keywords: List[str] = Field(default_factory=list)
    formatting_tips: List[str] = Field(default_factory=list)
    rewritten_bullets: List[BulletRewriteItem] = Field(default_factory=list)
    action_plan: List[str] = Field(default_factory=list)
    project_suggestions: List[str] = Field(default_factory=list)
    company_matches: List[CompanyMatchItem] = Field(default_factory=list)
    evaluation_source: str = Field(default="Senior Hiring Manager Audit Engine")
    spoken_summary: Optional[str] = None


class ChatMessage(BaseModel):
    role: str  # "system" | "user" | "assistant"
    content: str


class ChatRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")
    message: str = Field(default="", max_length=10000)
    history: Optional[List[ChatMessage]] = Field(default_factory=list)
    chat_history: Optional[List[Any]] = Field(default_factory=list)
    profile: Optional[StudentProfile] = None
    active_tab: Optional[str] = None
    page_context: Optional[Dict[str, Any]] = None
    user_context: Optional[Dict[str, Any]] = None
    voice_mode: Optional[bool] = False
    language: Optional[str] = "auto"
    camera_active: Optional[bool] = False
    live_frame_base64: Optional[str] = Field(default=None, max_length=1500000)


class CohortFilters(BaseModel):
    year: Optional[int] = Field(default=2026, ge=0, le=2100)
    branch: Optional[str] = Field(default="All", max_length=50)
    gender: Optional[str] = Field(default="All", max_length=50)
    skill: Optional[str] = Field(default="All", max_length=64)


class PaginatedCohortResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")
    page: int = Field(ge=1, default=1)
    page_size: int = Field(ge=1, le=100, default=25)
    total_records: int
    total_pages: int
    has_next: bool
    has_prev: bool
    records: List[Dict[str, Any]]


class UserSession(BaseModel):
    user_id: str = "usr_default"
    username: str = "Student"
    email: str = "candidate@pathfinder.ai"
    role: str = "student"
    auth_provider: str = "credentials"
    is_authenticated: bool = True
    token: Optional[str] = None
    last_active_at: Optional[float] = None


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    email: Optional[str] = Field(None, max_length=128)
    honeypot: Optional[str] = Field(None, description="Honeypot anti-bot trap")
    device_key: Optional[str] = Field(
        None,
        max_length=128,
        description="Random secret kept in this browser; ties a password-less login to this device only",
    )


class WebhookPayload(BaseModel):
    event: str = Field(..., max_length=64)
    timestamp: Optional[float] = None
    data: Dict[str, Any] = Field(default_factory=dict)


class LoginResponse(BaseModel):
    success: bool
    message: str
    user: UserSession
    token: str


class OAuthUrlsResponse(BaseModel):
    google_configured: bool
    github_configured: bool
    google_url: Optional[str] = None
    github_url: Optional[str] = None


class SkillGapItem(BaseModel):
    skill: str
    category: str
    current_level: float
    required_level: float
    priority: str
    actionable_step: str


class SkillGapAnalysis(BaseModel):
    strengths: List[str]
    critical_gaps: List[SkillGapItem]
    priorities: List[str]
    category_breakdown: Dict[str, float]
    target_role_fit: float


class DefenseEvaluationRequest(BaseModel):
    """Request payload for real-time project defense evaluation."""

    question_id: Optional[str] = Field("", max_length=64)
    category: str = Field(..., min_length=1, max_length=100)
    question: str = Field(..., min_length=5, max_length=2000)
    context: Optional[str] = Field("", max_length=1000)
    key_concepts: List[str] = Field(default_factory=list)
    reference_answer: Optional[str] = Field("", max_length=4000)
    candidate_answer: str = Field(..., min_length=1, max_length=8000)
    profile: Optional[StudentProfile] = None


class DefenseEvaluationResult(BaseModel):
    """Structured technical defense scorecard returned by LLM or strict rubric."""

    score: int = Field(..., ge=0, le=100)
    verdict: str
    strengths: List[str] = Field(default_factory=list)
    gaps: List[str] = Field(default_factory=list)
    model_answer: str
    evaluation_source: str = "gemini-ai"
    is_non_answer: bool = False


class InterviewEvaluationRequest(BaseModel):
    """Request payload for strict mock interview answer evaluation."""

    question_id: Optional[str] = Field("", max_length=64)
    company: Optional[str] = Field("", max_length=120)
    role: Optional[str] = Field("", max_length=120)
    round_type: Optional[str] = Field("", max_length=120)
    difficulty: Optional[str] = Field("", max_length=64)
    question: str = Field(..., min_length=5, max_length=2000)
    context_hint: Optional[str] = Field("", max_length=1000)
    key_concepts: List[str] = Field(default_factory=list)
    ideal_keywords: List[str] = Field(default_factory=list)
    benchmark_answer: Optional[str] = Field("", max_length=4000)
    candidate_answer: str = Field(..., min_length=1, max_length=8000)
    duration_seconds: Optional[int] = Field(0, ge=0, le=7200)
    profile: Optional[StudentProfile] = None


class InterviewEvaluationResult(BaseModel):
    """Structured multi-dimensional mock interview scorecard."""

    overall_score: int = Field(..., ge=0, le=100)
    technical_precision: int = Field(..., ge=0, le=100)
    communication_score: int = Field(..., ge=0, le=100)
    problem_solving_score: int = Field(..., ge=0, le=100)
    matched_keywords: List[str] = Field(default_factory=list)
    missing_keywords: List[str] = Field(default_factory=list)
    coach_verdict: str
    model_critique: str
    evaluation_source: str = "gemini-ai"
    is_non_answer: bool = False


class CodingArenaEvaluationRequest(BaseModel):
    """Honest code + viva submission payload for Live Coding & Viva Arena."""

    company: Optional[str] = Field("Amazon", max_length=120)
    role: Optional[str] = Field("SDE-1", max_length=120)
    title: Optional[str] = Field("", max_length=200)
    question: str = Field(..., min_length=5, max_length=2500)
    language: Optional[str] = Field("python", max_length=40)
    candidate_code: str = Field(default="", max_length=20000)
    starter_code: Optional[str] = Field("", max_length=20000)
    viva_explanation: str = Field(default="", max_length=6000)
    compile_success: bool = False
    compiler_output: str = Field(default="", max_length=8000)
    expected_output: Optional[str] = Field("", max_length=2000)
    output_matched: bool = False
    expected_keywords: List[str] = Field(default_factory=list)
    reference_solution: Optional[str] = Field("", max_length=20000)


class CodingArenaEvaluationResult(BaseModel):
    """Real zero-fake Hiring Committee Verdict for Live Coding & Viva Arena."""

    overall_score: int = Field(..., ge=0, le=100)
    code_score: int = Field(..., ge=0, le=100)
    viva_score: int = Field(..., ge=0, le=100)
    decision: str
    verdict_text: str
    code_feedback: str
    viva_feedback: str
    matched_keywords: List[str] = Field(default_factory=list)
    missing_keywords: List[str] = Field(default_factory=list)
    evaluation_source: str = "DAS AI Hiring Committee"


class GenerateCodingProblemRequest(BaseModel):
    """Request payload for endless company/role coding challenge generation."""

    company: Optional[str] = Field("Amazon", max_length=120)
    role: Optional[str] = Field("SDE-1", max_length=120)
    difficulty: Optional[str] = Field("Medium", max_length=64)
    existing_titles: List[str] = Field(default_factory=list)


class GeneratedCodingProblem(BaseModel):
    """Generated or curated self-contained coding + complexity viva problem."""

    id: str
    company: str
    role: str
    title: str
    difficulty: str = "Medium"
    question: str
    spoken_prompt: str
    sample_input: str
    expected_output: str
    expected_output_tokens: List[str] = Field(default_factory=list)
    starter_python: str
    solution_python: str
    complexity_explanation: str
    expected_keywords: List[str] = Field(default_factory=list)


