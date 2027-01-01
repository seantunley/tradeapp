"""Bounded Live controls with a fake WebRTC offer and a fake provider sideband."""
import asyncio
import json
from unittest.mock import AsyncMock

from fastapi import HTTPException
import pytest

from services import inspection_live as live


AUDIO = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n"
CAMERA = "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\na=rtpmap:96 H264/90000\r\n"
USER = {"id": "inspector", "dealership_id": "shop", "role": "dealer"}
CAR = {"make": "Example", "model": "Hatch"}


def test_only_send_only_video_after_opt_in_and_enabled_feature():
    assert not live.video_offer(AUDIO, False)
    assert live.video_offer(AUDIO + CAMERA, True)
    for offer, allowed in ((AUDIO + CAMERA, False), (AUDIO + CAMERA + CAMERA, True),
                           (AUDIO + CAMERA.replace("UDP/TLS/RTP/SAVPF", "RTP/AVP"), True),
                           (AUDIO + CAMERA.replace("H264", "VP8"), True),
                           (AUDIO + CAMERA.replace("sendonly", "sendrecv"), True),
                           (AUDIO + CAMERA.replace("video ", "VIDEO\t"), False)):
        with pytest.raises(HTTPException):
            live.video_offer(offer, allowed)
    assert "Never diagnose" in live.guidance(True, True)
    assert "Do not delegate" in live.guidance(True, False)
    assert "No camera" in live.guidance(False, True)


@pytest.mark.parametrize("question", [
    "The bonnet needs paint for R1000.", "Tell me a joke", "How much to respray the bonnet and boot?",
    "How much to replace the bonnet badge?", "How much to replace a light?", "How much for this?",
    "Don't estimate a valet.", "How much to replace the front bumper? Never mind.",
])
def test_no_lookups_for_statements_ambiguous_parts_or_multiple_repairs(question):
    assert live.requested_work(question) is None


@pytest.mark.parametrize("question,panel", [
    ("How much to respray the bonnet?", "bonnet"), ("Ava, how much for a valet?", "detail_valet"),
    ("What’s the cost to replace the windscreen?", "windscreen"),
    ("How much would it cost to replace brake pads?", "brakes"),
    ("What would it cost to respray the left rear door?", "left_rear_door"),
    ("How much to replace the right headlight?", "right_headlight"),
])
def test_named_operation_and_canonical_part(question, panel):
    assert live.requested_work(question).panel == panel
    assert live.observations("Dealer: " + question) == ""


def test_pricing_questions_are_separate_from_dealer_observations():
    conversation = ("Dealer: Bonnet scratched. How much to respray the bonnet?\n"
                    "Dealer: How much to replace a badge? Add the boot badge for 450 rand.")
    assert live.observations(conversation) == "Dealer: Bonnet scratched.\nDealer: Add the boot badge for 450 rand."
    assert live.observations("Dealer: Estimate 800 rand for the bonnet.") == "Dealer: Estimate 800 rand for the bonnet."
    assert live.observations("Dealer: How much for 2 tyres") == ""
    assert live.observations("How much to respray the bonnet? Two thousand rand.") == "Two thousand rand."
    assert live.observations("Estimate to respray the bonnet. Is it 2k?") == "Is it 2k?"


@pytest.mark.parametrize("statement", [
    "Estimate for the bonnet is two thousand rand.",
    "Estimate for the bonnet. Two thousand rand.",
    "Estimate to respray the bonnet. Two thousand rand.",
    "Estimate for the bonnet is 2k.",
    "Estimate to respray the bonnet. 2 K.",
    "Estimate to respray the bonnet 2000 rand.",
    "Estimate to replace the windscreen is 1900 rand.",
    "The bonnet is dented. Estimate for the bonnet is two thousand rand.",
    "Estimate for the boot badge R1,500.",
    "Estimate to respray the bonnet two and a half grand",
    "Estimate to replace the windscreen 1900",
])
def test_dealer_estimates_survive_extraction_filter_without_triggering_a_lookup(statement):
    assert live.requested_work(statement) is None
    assert live.observations(statement) == statement
    assert live.observations("Dealer: How much for 2 tyres? " + statement) == "Dealer: " + statement
    assert live.observations(statement + "\nDealer: How much to replace a badge") == statement


def test_delegation_is_private_bounded_and_reads_cached_evidence_only(monkeypatch):
    assert live.ReconDelegate.create(USER, {**CAR, "vin": "private"}) is None
    delegate = live.ReconDelegate.create(USER, CAR)
    monkeypatch.setattr(live.ava_settings, "is_enabled", AsyncMock(return_value=True))
    monkeypatch.setattr(live, "reload_user", AsyncMock(return_value=USER))
    monkeypatch.setattr(live.recon, "dealer", AsyncMock(return_value=(USER, "Gauteng")))
    fake = {"amount": 850, "label": "Respray one panel", "confidence": "High", "internal": "sensitive"}
    calculate = AsyncMock(return_value={"lines": [fake]})
    monkeypatch.setattr(live.recon, "calculate", calculate)

    async def run():
        ws = AsyncMock()
        def ask(i):
            delegate.receive(ws, {"type": "session.input_transcript.delta", "delta": "How much to ",
                                  "start_ms": 0, "end_ms": 50})
            delegate.receive(ws, {"type": "session.input_transcript.delta", "delta": "respray the bonnet?",
                                  "start_ms": 50, "end_ms": 280})
            delegate.receive(ws, {"type": "session.delegation.created", "offset_ms": 400,
                                  "delegation": {"id": str(i), "target": "client"}})
        ask(1)
        await delegate.task
        answer = json.loads(ws.send.await_args.args[0])
        assert answer["delegation_id"] == "1" and answer["type"] == "session.commentary.append"
        assert "850 rand" in answer["content"] and "sensitive" not in str(answer) and "Example" not in str(answer)
        assert calculate.await_args.kwargs == {"request": False}
        assert calculate.await_args.args[0].marks[0].operation == "body_spray"
        ask(1)
        assert calculate.await_count == 1
        fake["indicative"] = True
        ask(2)
        await delegate.task
        assert "850" not in json.loads(ws.send.await_args.args[0])["content"]
        live.reload_user.return_value = {**USER, "dealership_id": "changed"}
        ask(3)
        await delegate.task
        assert calculate.await_count == 2
        live.ava_settings.is_enabled.return_value = False
        for index in range(4, 20):
            ask(index)
            await delegate.task
        assert calculate.await_count == 2 and live.reload_user.await_count == 3
        assert delegate.priced == 1 and len(delegate.seen) == 6
        await delegate.close()

    asyncio.run(run())
