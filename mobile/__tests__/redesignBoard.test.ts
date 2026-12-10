/** Submissions (#480): rows, where each car stands in the live feed (#454), the chips and the search. */
import { describe, expect, it } from "@jest/globals";
import { feedLine, feedUntil, STATUS, statusOf } from "@/src/redesign/carStatus";
import { stageOf } from "@/src/redesign/vehicle/model";
import { card, counts, feedStatus, pick, SHORT_STAGE } from "@/src/redesign/submissions/board";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T10:00:00Z");
const car = { id: "s1", status: "priced", reference: "TA-1", year_registered: 2019, make_name: "Toyota", model_name: "Hilux",
  created_at: "2026-12-01T10:00:00Z", cover_count: 3, highest_cover_zar: 330000, top_cover_zar: 320000, vin: "AHT123", license_number: "CA 123 456", mileage: 86000 };

describe("submissions rows", () => {
  it("shows an open car's top open cover, a decided car's highest", () => {
    expect(card(car).top).toBe("R 320 000");
    const sold = { ...car, deal: { done: true, sold: true, sale_price_zar: 318000, sold_at: "2026-12-05T09:00:00Z" } };
    expect([card(sold).top, card(sold).amount]).toEqual(["R 330 000", "R 318 000"]);
    expect(card({ ...car, top_cover_zar: null }).top).toBe("—");
  });

  it("counts down to the feed deadline and falls back to the date for a submitted car without one", () => {
    expect(feedStatus(card(car), NOW)).toEqual({ label: "8d 0h left" });
    expect(feedStatus(card(car), NOW + 8 * DAY)).toEqual({ label: "Feed ended" });
    expect(feedStatus(card({ ...car, status: "pending", feed_until: "2026-12-07T13:30:00Z" }), NOW)).toEqual({ label: "3h 30m left" });
    expect(feedStatus(card({ ...car, status: "pending", feed_until: null }), NOW)).toEqual({ label: "Submitted on", date: "1 Dec 2026" });
    expect(feedStatus(card({ ...car, deal: { done: true } }), NOW)).toEqual({ label: "Off feed" });
    expect(feedStatus(card({ ...car, deal: { done: false } }), NOW)).toEqual({ label: "Off feed" });
  });

  it("takes the server's feed_until when it sends one", () => {
    expect(feedUntil({ ...car, feed_until: "2026-12-20T10:00:00Z" })).toBe(Date.parse("2026-12-20T10:00:00Z"));
    expect(feedUntil(car)).toBe(Date.parse(car.created_at) + 14 * DAY);
    expect(feedLine({})).toBe("");
  });

  it("believes the server that a car takes no covers, and never calls an unvalued car ready to sell", () => {
    expect(feedStatus(card({ ...car, can_place_cover: false }), NOW)).toEqual({ label: "Off feed" });
    const none = card({ ...car, status: "declined" });
    expect([none.stage, feedStatus(none, NOW)]).toEqual(["none", { label: "Off feed" }]);
    expect(counts([none]).none).toBe(1);
    expect(pick([none], "decide", "")).toEqual([]);
    expect(SHORT_STAGE.decide).toBe("Your call"); // Get cover's list still reads it
  });

  it("uses the list's thumbnail", () => {
    expect(card({ ...car, front_photo: "data:image/jpeg;base64,x" }).thumbnail).toBe("data:image/jpeg;base64,x");
  });

  it("counts each chip and filters by chip and search", () => {
    const cards = [car, { ...car, id: "s2", status: "pending", make_name: "BMW" }, { ...car, id: "s3", vin: null, deal: { done: false } }].map(card);
    expect(counts(cards)).toEqual({ all: 3, decide: 1, waiting: 0, await: 1, done: 0, nodeal: 1, none: 0 });
    expect(pick(cards, "await", "").map((c) => c.id)).toEqual(["s2"]);
    expect(pick(cards, "all", "bmw").map((c) => c.id)).toEqual(["s2"]);
    expect(pick(cards, "all", "hT12").length).toBe(2);
    for (const query of ["hilux", " tA-1 ", "cA123456", "CA 123 456"]) {
      expect(pick(cards, "decide", query).map(c => c.id)).toEqual(["s1"]);
    }
  });

  it("uses the total received and confirmed feed eligibility for the waiting badge without changing the deal stage", () => {
    const pending = { ...car, status: "pending", can_place_cover: true, cover_count: 0, open_cover_count: 0 };
    const ready = { ...pending, status: "priced", cover_count: 2 };
    const cases = [
      [pending, "Awaiting covers"],
      [{ ...pending, can_place_cover: false }, "In progress"],
      [{ ...pending, cover_count: undefined }, "In progress"],
      [{ ...pending, status: "priced", cover_count: undefined }, "Ready to sell"],
      [{ ...ready, open_cover_count: 1 }, "Ready to sell"],
      [ready, "Ready to sell"],
      [{ ...pending, status: "declined" }, "Check submission"],
      [{ ...pending, deal: { done: true } }, "Deal done"],
      [{ ...pending, deal: { done: false } }, "No deal"],
    ] as const;
    for (const [row, label] of cases) expect(STATUS[statusOf(row)].label).toBe(label);
    expect(counts([card(pending), card(ready)]).waiting).toBe(1);
    expect(pick([card(pending), card(ready)], "waiting", "Hilux")).toEqual([card(pending)]);
    expect(stageOf(pending)).toBe("await");
  });
});
