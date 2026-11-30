"""Report helpers: empty vendor results aren't billable, vendor names never reach our PDFs, stray markup can't
break a PDF, and Ferrari model years aren't put in the future."""
import io
import os


def setup_module():
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")


def test_empty_vendor_results_are_not_data():
    from server import vendor_result_has_data as has
    assert not has({"status": "ok", "vin": "X", "options": [], "warnings": []})
    assert not has({"status": "ok", "services": [], "make": "LAND ROVER"})
    assert not has(None)
    assert has({"status": "ok", "options": [{"code": "S5AC", "description": "Adaptive LED"}]})
    assert has({"status": "ok", "model": "911 Carrera"})


def test_white_label():
    from pdf_safety import white_label as w
    assert w("Service History (Kredo)") == "Service History"
    assert w("CarTrust NaTIS History") == "NaTIS History"
    assert "Kredo" not in w("Values from Kredo Mobility match the Kredo figure.")


def test_safe_paragraph_renders_stray_markup():
    import pdf_safety  # noqa: F401
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate
    buf = io.BytesIO()
    st = getSampleStyleSheet()["Normal"]
    SimpleDocTemplate(buf).build([Paragraph("Note: price < R100 & <odd> tag", st), Paragraph("<b>bold</b>", st)])
    assert buf.getvalue()[:5] == b"%PDF-"


def test_ferrari_model_year_not_in_future():
    from services.ferrari_vin import decode_ferrari_vin
    r = decode_ferrari_vin("ZFFKW64A790167890")  # position 10 '9'
    assert (r.get("model_year") or r.get("year")) == 2009
