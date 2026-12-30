"""The valuation PDF cache must be invalidated by any change the PDF shows, including paid CarTrust data."""
import os


def test_etag_tracks_everything_the_pdf_reads():
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    from server import _compute_valuation_pdf_etag as etag

    sub = {"id": "s1", "reference": "TA-1", "reports": {"kredo_cartrust": {"status": "pending"}}, "bimmer_spec": None}
    base = etag(sub, [], [], expired=False)
    assert etag({**sub, "pdf_cache_etag": "x", "pdf_cache_url": "y"}, [], [], expired=False) == base  # cache pointers ignored
    assert etag({**sub, "reports": {"kredo_cartrust": {"status": "completed"}}}, [], [], expired=False) != base  # CarTrust
    assert etag({**sub, "bimmer_spec": {"options": ["S5AC"]}}, [], [], expired=False) != base  # BMW options field
    assert etag(sub, [{"id": "o1", "type": "outvin_spec", "status": "delivered"}], [], expired=False) != base
    assert etag(sub, [], [], expired=False, dealership={"name": "New name"}) != base
    assert etag(sub, [], [], expired=False, submitter={"dealer_info": {"phone": "082"}}) != base


def test_a_police_assigned_vin_is_marked_in_the_report():
    """#1632: the badge and note under a VIN starting AAPV, and nothing under any other."""
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    from pdf_valuation.vehicle import vin_cell

    marked = vin_cell("AAPV0000000000000").getPlainText()
    assert marked.startswith("AAPV0000000000000") and "Police Assigned VIN" in marked and "original VIN" in marked
    assert vin_cell("AAVZZZ6RZHU000001").getPlainText() == "AAVZZZ6RZHU000001"
    assert vin_cell(None).getPlainText() == "—"
