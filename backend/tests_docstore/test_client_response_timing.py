"""#1302. Fixed diagnostic dimensions only. The existing batch and local meter bound memory."""
import unittest
from unittest.mock import patch

from pydantic import ValidationError

from core import client_performance as perf
from core.ops_telemetry import Meter


def sample(target, cohort, **extra):
    return dict(platform="web", kind="phase", target=target, cohort=cohort, outcome="ok", ms=425, **extra)


class ResponseTimingTest(unittest.TestCase):
    def test_other_panels_keep_sampling_status_without_merging_or_sending_rows(self):
        with patch.object(perf, "enabled", return_value=True), patch.object(perf, "meter") as meter:
            meter.summary.return_value = [{"key": "web/phase/gallery/photo_wait/ok"}]
            compact = perf.snapshot(detail=False)
            self.assertTrue(compact["enabled"])
            self.assertEqual(compact["rows"], [])
            meter.summary.assert_not_called()
            self.assertEqual(perf.snapshot(detail=True)["rows"], meter.summary.return_value)
            meter.summary.assert_called_once_with(15)

    def test_report_and_gallery_stages_are_distinct(self):
        phases = [sample(target, stage) for target in ("owner_report", "cover_report")
                  for stage in ("pdf_headers", "pdf_ready", "viewer_load")]
        phases.append(sample("gallery", "photo_wait"))
        with patch.object(perf, "meter", Meter()):
            perf.record(perf.Batch(events=phases))
            keys = {row["key"] for row in perf.meter.summary(15)}
        self.assertEqual(keys, {f"web/phase/{s['target']}/{s['cohort']}/ok" for s in phases})

    def test_rejects_unknown_identifiers_crossed_stages_and_urls(self):
        for bad in (sample("gallery", "pdf_ready"), sample("owner_report", "photo_wait"),
                    sample("home", "viewer_load"), sample("cover_report", "optional"),
                    sample("cover_report", "pdf_headers", url="/private.pdf"),
                    sample("gallery", "photo_wait", photo="car-id"), sample("gallery/car-id", "photo_wait")):
            with self.assertRaises(ValidationError):
                perf.Batch(events=[bad])

    def test_extra_endpoints_are_network_only(self):
        for name in ("home_analytics", "home_ticker", "session_check"):
            request = {**sample(name, "network"), "kind": "api", "status_family": "2xx"}
            self.assertEqual(perf.Event(**request).target, name)
            with self.assertRaises(ValidationError):
                perf.Event(**sample(name, "background"))
