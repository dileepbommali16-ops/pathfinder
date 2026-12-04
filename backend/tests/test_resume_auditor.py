from backend.resume_auditor import _build_bullet_rewrites


def test_bullet_rewrites_use_fallbacks_when_no_projects_are_detected():
    rewrites = _build_bullet_rewrites([], toy_only=True, low="streamlit")

    assert len(rewrites) == 2
    assert rewrites[0].before == "Built Movie Recommendation / ML App using Streamlit"
    assert rewrites[1].before == "Created Prediction / Academic Mini-Project in Python"
