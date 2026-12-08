"""#406: the valuation PDF prints the vehicle insights under the names they are stored with (recalls' summaries,
common issues, the buying checklist), and still reads insights stored under the older names."""
import os


def setup_module():
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")


def _text(insights: dict) -> str:
    from pdf_valuation.context import PdfContext
    from pdf_valuation.market import add_insights
    ctx = PdfContext(sub={"vehicle_insights": {"insights": insights}}, reports=[], expired=False, cover_offers=None,
                     images=None)
    add_insights(ctx)
    return "\n".join(getattr(f, "text", "") for f in ctx.story)


def test_stored_names_are_printed():
    text = _text({
        "recalls": [{"title": "Airbag inflator", "summary": "Driver airbag may rupture.", "severity": "high"}],
        "common_issues": [{"title": "Timing chain", "summary": "Stretches early.", "typical_cost_zar": "R8,000"}],
        "buying_checklist": ["Listen for a cold-start rattle"],
    })
    assert "Airbag inflator" in text and "Driver airbag may rupture." in text
    assert "Timing chain" in text and "Stretches early. (typical cost: R8,000)" in text
    assert "Buying checklist" in text and "Listen for a cold-start rattle" in text


def test_older_names_still_print():
    text = _text({"known_issues": [{"title": "Gearbox", "description": "Harsh shifts."}],
                  "recommendations": ["Test drive cold"]})
    assert "Gearbox" in text and "Harsh shifts." in text and "Test drive cold" in text
