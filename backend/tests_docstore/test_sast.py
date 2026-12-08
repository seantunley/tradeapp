"""#671: every time a person reads is SAST. Stored times are UTC; 22:30 UTC on the 8th is 00:30 on the 9th in SAST."""
from datetime import datetime, timezone

from core.sast import in_sast, sast_date, sast_datetime
from pdf_valuation.theme import fmt_date, fmt_datetime


def test_stored_utc_times_read_in_sast():
    late = "2026-12-08T22:30:00+00:00"
    assert sast_datetime(late) == "9 Dec 2026 at 00:30 SAST" and sast_date(late) == "9 Dec 2026"
    assert sast_datetime("2026-12-08T22:30:00Z") == "9 Dec 2026 at 00:30 SAST"            # "Z"
    assert sast_datetime("2026-12-08T22:30:00") == "9 Dec 2026 at 00:30 SAST"             # no zone: UTC
    assert sast_datetime(datetime(2026, 12, 8, 22, 30, tzinfo=timezone.utc)) == "9 Dec 2026 at 00:30 SAST"
    epoch = datetime(2026, 12, 8, 22, 30, tzinfo=timezone.utc).timestamp()
    assert sast_datetime(epoch) == "9 Dec 2026 at 00:30 SAST"                              # epoch seconds
    assert in_sast(1796768000).utcoffset().total_seconds() == 7200
    assert sast_date("not a time", "—") == "—" and sast_datetime(None) == ""
    assert in_sast(datetime.max) is None and sast_date(datetime.max.replace(tzinfo=timezone.utc), "?") == "?"  # overflow
    for bad in (float("nan"), float("inf"), 1e20):  # #672 review: not a time is None, never an error
        assert in_sast(bad) is None and sast_datetime(bad, "?") == "?"
    assert sast_datetime("2026-12-08T22:30:00-05:00") == "9 Dec 2026 at 05:30 SAST"       # another offset


def test_the_pdf_helpers_say_sast_and_keep_plain_dates():
    assert fmt_datetime("2026-12-08T21:14:00+00:00") == "8 Dec 2026 at 23:14 SAST"          # the owner's report
    assert fmt_date("2026-12-08T22:30:00+00:00") == "9 Dec 2026"
    assert fmt_date("2026-06-01") == "1 Jun 2026"                                          # a date: never moved
    assert "UTC" not in fmt_datetime("2026-12-08T21:14:00Z")
