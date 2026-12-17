from backend.resume_auditor import _build_bullet_rewrites


def test_bullet_rewrites_use_placeholder_when_no_projects_are_detected():
    rewrites = _build_bullet_rewrites([], toy_only=True, low="streamlit")

    assert len(rewrites) == 1
    assert rewrites[0].before == "[Paste one project line from your resume]"
    assert "[" in rewrites[0].after


def test_bullet_rewrites_never_invent_numbers():
    rewrites = _build_bullet_rewrites(["Movie Recommender using Streamlit"], toy_only=True, low="streamlit")

    assert rewrites[0].before == "Movie Recommender using Streamlit"
    assert not any(ch.isdigit() for ch in rewrites[0].after)