/** Submissions (#480): rows, where each car stands in the live feed (#454), the chips and the search. */
import { describe, expect, it } from "@jest/globals";
import { feedLine, feedUntil, statusOf, submissionStatusOf, SUBMISSION_STATUS } from "@/src/redesign/carStatus";
import { stageOf } from "@/src/redesign/vehicle/model";
import { card, counts, feedStatus, pick } from "@/src/redesign/submissions/board";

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
    expect(feedStatus(card(car), NOW + 8 * DAY)).toEqual({ label: "Covers closed" });
    expect(feedStatus(card({ ...car, status: "pending", feed_until: "2026-12-07T13:30:00Z" }), NOW)).toEqual({ label: "3h 30m left" });
    expect(feedStatus(card({ ...car, status: "pending", feed_until: null }), NOW)).toEqual({ label: "Submitted on", date: "1 Dec 2026" });
    expect(feedStatus(card({ ...car, deal: { done: true } }), NOW)).toEqual({ label: "Covers closed" });
    expect(feedStatus(card({ ...car, deal: { done: false } }), NOW)).toEqual({ label: "Covers closed" });
  });

  it("takes the server's feed_until when it sends one", () => {
    expect(feedUntil({ ...car, feed_until: "2026-12-20T10:00:00Z" })).toBe(Date.parse("2026-12-20T10:00:00Z"));
    expect(feedUntil(car)).toBe(Date.parse(car.created_at) + 14 * DAY);
    expect(feedLine({})).toBe("");
  });

  it("keeps cars with no recorded outcome in progress even when off feed", () => {
    expect(feedStatus(card({ ...car, can_place_cover: false }), NOW)).toEqual({ label: "Covers closed" });
    const none = card({ ...car, status: "declined" });
    expect([none.stage, feedStatus(none, NOW)]).toEqual(["none", { label: "Covers closed" }]);
    expect(counts([none]).progress).toBe(1);
    expect(counts([none]).check).toBe(1);
    expect(pick([none], "check", "")).toEqual([none]);
    expect(pick([none], "nodeal", "")).toEqual([]);
  });

  it("uses the photo in the row, or the car itself while its photo is still to come (#1459)", () => {
    expect(card({ ...car, front_photo: "data:image/jpeg;base64,x" }).photo).toBe("data:image/jpeg;base64,x");
    const waiting = { ...car, front_photo: null, thumbnail_pending: true };
    expect(card(waiting).photo).toBe(waiting);
    expect(card({ ...car, front_photo: null }).photo).toBeNull();
  });

  it("counts each chip and filters by chip and search", () => {
    const pending = { ...car, id: "s2", status: "pending", reference: "TA-2", license_number: "CA 456 789", make_name: "BMW", model_name: "X3" };
    const cards = [car, pending, { ...car, id: "s3", vin: null, deal: { done: false } }].map(card);
    expect(counts(cards)).toEqual({ all: 3, progress: 2, done: 0, nodeal: 1, check: 0 });
    expect(pick(cards, "progress", "").map((c) => c.id)).toEqual(["s1", "s2"]);
    expect(pick(cards, "all", "bmw").map((c) => c.id)).toEqual(["s2"]);
    expect(pick(cards, "all", "hT12").length).toBe(2);
    for (const query of ["hilux", " tA-1 ", "cA123456", "CA 123 456"]) {
      expect(pick(cards, "progress", query).map(c => c.id)).toEqual(["s1"]);
    }
  });

  it("shows one in-progress state across the different active cover stages", () => {
    const pending = { ...car, status: "pending", can_place_cover: true, cover_count: 0, open_cover_count: 0 };
    const ready = { ...pending, status: "priced", cover_count: 2 };
    const cases = [
      [pending, "In Progress"],
      [{ ...pending, can_place_cover: false }, "In Progress"],
      [{ ...pending, cover_count: undefined }, "In Progress"],
      [{ ...pending, status: "priced", cover_count: undefined }, "In Progress"],
      [{ ...ready, open_cover_count: 1 }, "In Progress"],
      [ready, "In Progress"],
      [{ ...pending, status: "declined" }, "In Progress"],
      [{ ...pending, deal: { done: true } }, "Deal Done"],
      [{ ...pending, deal: { done: false } }, "No Deal Done"],
    ] as const;
    for (const [row, label] of cases) expect(SUBMISSION_STATUS[submissionStatusOf(row)].label).toBe(label);
    expect(statusOf(pending)).toBe("waiting");
    expect(statusOf(ready)).toBe("decide");
    expect(pick([card(pending), card(ready)], "progress", "Hilux")).toEqual([card(pending), card(ready)]);
    expect(stageOf(pending)).toBe("await");
  });
});
