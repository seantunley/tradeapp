import { expect, test } from "@jest/globals";
import { parseOwnerPreview, parseCoverPreview, parseBoard } from "@/src/redesign/useSessionLists";

test("owner preview accepts only the small display projection of the requested car", () => {
  expect(parseOwnerPreview({ submission: { id: "car", make_name: "VW", mileage: 100 } }, "car"))
    .toEqual({ submission: { id: "car", make_name: "VW", mileage: 100 } });
  for (const extra of [{ photos: {} }, { price: 100 }, { market_values: {} }, { make_name: { private: "data" } }, { reference: "x".repeat(5000) }]) {
    expect(() => parseOwnerPreview({ submission: { id: "car", ...extra } }, "car")).toThrow("Invalid owner preview");
  }
  expect(() => parseOwnerPreview({ submission: { id: "another" } }, "car")).toThrow("Invalid owner preview");
});

test("cover preview admits only typed display fields and strips wrapper metadata", () => {
  const submission = { id: "car", make_name: "VW", mileage: 100, extras_fitted: ["Sunroof"],
    marked_panels: [{ panel: "bonnet", state: "painted", microns: 180 }] };
  expect(parseCoverPreview({ submission, metadata: { grant: "not retained" } }, "car")).toEqual({ submission });
  for (const extra of [
    { photos: {} }, { my_cover: {} }, { vin: "private" }, { dealer_name: "private" },
    { extras_fitted: [{ token: "private" }] }, { marked_panels: [{ panel: "bonnet", grant: "private" }] },
    { make_name: "x".repeat(600000) }, { mileage: Infinity },
  ]) expect(() => parseCoverPreview({ submission: { ...submission, ...extra } }, "car")).toThrow("Invalid cover preview");
  expect(() => parseCoverPreview({ submission }, "another")).toThrow("Invalid cover preview");
});

test("board projection preserves authoritative truncation and limit", () => {
  expect(parseBoard({ submissions: [{ id: "car", private: "hidden" }], truncated: true, limit: 1000 }))
    .toEqual({ submissions: [{ id: "car" }], truncated: true, limit: 1000 });
  expect(() => parseBoard({ submissions: [{ id: "car" }], truncated: "false" })).toThrow("Invalid board coverage");
});
