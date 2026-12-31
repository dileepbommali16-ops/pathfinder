from backend import data_service


def test_evaluate_candidate_does_not_invent_scores():
    result = data_service.execute_data_tool("evaluate_candidate", {"cgpa": 8})
    metrics = result["candidate_metrics"]
    assert metrics["coding"] is None
    assert metrics["communication"] is None
    assert metrics["internships"] is None


def test_evaluate_candidate_keeps_supplied_scores():
    arguments = {"cgpa": 8, "coding": 6, "communication": "9", "internships": 2}
    metrics = data_service.execute_data_tool("evaluate_candidate", arguments)["candidate_metrics"]
    assert (metrics["coding"], metrics["communication"], metrics["internships"]) == (6.0, 9.0, 2)


def test_column_mean_is_none_without_rows():
    assert data_service._column_mean(data_service.pd.DataFrame(), "cgpa") is None
