import asyncio
import base64
import io
import threading

from PIL import Image

from core import cover_view


def test_list_projection_preserves_metadata_stripping_and_order():
    buf = io.BytesIO()
    im = Image.new("RGB", (20, 20), "red")
    exif = Image.Exif()
    exif[270] = "private camera description"
    im.save(buf, format="JPEG", exif=exif)
    thumb = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    rows = [{"id": str(i), "make_name": "Ford", "thumbnail": thumb, "dealer_email": "private@example.com",
             "price": 12345} for i in range(19)]
    expected = [cover_view.list_card(row) for row in rows]
    result = asyncio.run(cover_view.list_cards(rows))
    assert result == expected
    assert [row["id"] for row in result] == [row["id"] for row in rows]
    assert all("dealer_email" not in row and "price" not in row for row in result)
    with Image.open(io.BytesIO(base64.b64decode(result[0]["thumbnail"].split(",", 1)[1]))) as cleaned:
        assert not cleaned.getexif()


def test_list_projection_runs_in_worker_and_handles_empty(monkeypatch):
    thread = threading.get_ident()
    def card(row):
        assert threading.get_ident() != thread
        return row
    monkeypatch.setattr(cover_view, "list_card", card)
    assert asyncio.run(cover_view.list_cards([{"id": "a"}])) == [{"id": "a"}]
    assert asyncio.run(cover_view.list_cards([])) == []
