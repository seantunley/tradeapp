/** Submissions (#480): rows, where each car stands in the live feed (#454), the chips and the search. */
import { describe, expect, it } from "@jest/globals";
import { feedLine, feedUntil } from "@/src/redesign/carStatus";
import { card, counts, pick, SHORT_STAGE } from "@/src/redesign/submissions/board";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T10:00:00Z");
const car = { id: "s1", status: "priced", reference: "TA-1", year_registered: 2019, make_name: "Toyota", model_name: "Hilux",
  created_at: "2026-12-01T10:00:00Z", cover_count: 3, highest_cover_zar: 330000, top_cover_zar: 320000, vin: "AHT123", mileage: 86000 };

describe("submissions rows", () => {
  it("shows an open car's top open cover, a decided car's highest", () => {
    expect(card(car, NOW).top).toBe("R 320 000");
    const sold = { ...car, deal: { done: true, sold: true, sale_price_zar: 318000, sold_at: "2026-12-05T09:00:00Z" } };
    expect([card(sold, NOW).top, card(sold, NOW).amount]).toEqual(["R 330 000", "R 318 000"]);
    expect(card({ ...car, top_cover_zar: null }, NOW).top).toBe("—");
  });

  it("says where each car stands", () => {
    expect(card(car, NOW).standing).toBe("In the live feed until 15 Dec 2026");
    expect(card({ ...car, created_at: new Date(NOW - 15 * DAY).toISOString() }, NOW).standing).toBe("No longer in the live feed");
    expect(card({ ...car, status: "pending", created_at: new Date(NOW - 2 * 3_600_000).toISOString() }, NOW).standing).toBe("Submitted 2h ago");
    expect(card({ ...car, deal: { done: true, sale_price_zar: 318000, sold_at: "2026-12-05T09:00:00Z" } }, NOW).standing).toBe("Sold 5 Dec 2026 · R 318 000");
    expect(card({ ...car, deal: { done: true, buyer: { kind: "stock" } } }, NOW).standing).toBe("Kept for stock");
    expect(card({ ...car, deal: { done: false } }, NOW).standing).toBe("Closed without a trade");
  });

  it("takes the server's feed_until when it sends one", () => {
    expect(feedUntil({ ...car, feed_until: "2026-12-20T10:00:00Z" })).toBe(Date.parse("2026-12-20T10:00:00Z"));
    expect(feedUntil(car)).toBe(Date.parse(car.created_at) + 14 * DAY);
    expect(feedLine({})).toBe("");
  });

  it("believes the server that a car takes no covers, and never calls an unvalued car ready to sell", () => {
    expect(card({ ...car, can_place_cover: false }, NOW).standing).toBe("No longer in the live feed");
    const none = card({ ...car, status: "declined" }, NOW);
    expect([none.stage, none.standing]).toEqual(["none", "TransUnion couldn't value it"]);
    expect(counts([none]).none).toBe(1);
    expect(pick([none], "decide", "")).toEqual([]);
    expect(SHORT_STAGE.decide).toBe("Your call"); // Get cover's list still reads it
  });

  it("uses the list's thumbnail", () => {
    expect(card({ ...car, front_photo: "data:image/jpeg;base64,x" }, NOW).thumbnail).toBe("data:image/jpeg;base64,x");
  });

  it("counts each chip and filters by chip and search", () => {
    const cards = [car, { ...car, id: "s2", status: "pending", make_name: "BMW" }, { ...car, id: "s3", deal: { done: false } }].map((c) => card(c, NOW));
    expect(counts(cards)).toEqual({ all: 3, decide: 1, await: 1, done: 0, nodeal: 1, none: 0 });
    expect(pick(cards, "await", "").map((c) => c.id)).toEqual(["s2"]);
    expect(pick(cards, "all", "bmw").map((c) => c.id)).toEqual(["s2"]);
    expect(pick(cards, "all", "aht123").length).toBe(3);
  });
});


it("counts every chip in a large mixed list without mutating rows", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => card({ ...car, id: String(i),
    status: i % 2 ? "pending" : "priced" }, NOW));
  const first = rows[0];
  expect(counts(rows)).toEqual({ all: 1000, decide: 500, await: 500, done: 0, nodeal: 0, none: 0 });
  expect(rows[0]).toBe(first);
  expect(counts([])).toEqual({ all: 0, decide: 0, await: 0, done: 0, nodeal: 0, none: 0 });
});
