import { expect, test } from "@jest/globals";
import { parseOwnerPreview } from "@/src/redesign/useSessionLists";

test("owner preview accepts only the small display projection of the requested car", () => {
  expect(parseOwnerPreview({ submission: { id: "car", make_name: "VW", mileage: 100 } }, "car"))
    .toEqual({ submission: { id: "car", make_name: "VW", mileage: 100 } });
  for (const extra of [{ photos: {} }, { price: 100 }, { market_values: {} }, { make_name: { private: "data" } }, { reference: "x".repeat(5000) }]) {
    expect(() => parseOwnerPreview({ submission: { id: "car", ...extra } }, "car")).toThrow("Invalid owner preview");
  }
  expect(() => parseOwnerPreview({ submission: { id: "another" } }, "car")).toThrow("Invalid owner preview");
});
