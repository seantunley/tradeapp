"""Pure contract checks; no calls to a paid provider."""
import pytest
from routes import inspection

def test_proposals_use_submission_schema():
    assert inspection.proposal([{"panel": "engine", "state": "Oil leak", "recon_zar": 1200}])[0]["recon_zar"] == 1200
    for bad in ([{"panel": "engine", "state": "No issues found"}],
                [{"panel": "engine", "state": "Dents"}],
                [{"panel": "engine", "state": "Oil leak", "recon_zar": 1.5}],
                [{"panel": "engine", "state": "Oil leak", "microns": 100}]):
        with pytest.raises(ValueError):
            inspection.proposal(bad)

def test_photo_feedback():
    assert inspection.photo_feedback({"status": "retake", "issues": ["wrong_view"]}) == {"status": "retake", "issues": ["wrong_view"]}
    with pytest.raises(ValueError):
        inspection.photo_feedback({"status": "ok", "issues": ["wrong_view"]})

def test_production_disabled(monkeypatch):
    monkeypatch.setattr(inspection.config, "APP_STAGE", "production")
    monkeypatch.setenv("OPENAI_INSPECTION_API_KEY", "fake-test-value")
    assert not inspection.enabled()
