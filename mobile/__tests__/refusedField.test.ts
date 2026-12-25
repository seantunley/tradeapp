/** A refused form in the dealer's words (#1536): the answer to check and its step, never the server's own text. */
import { expect, test } from "@jest/globals";

import { refusedField } from "@/src/features/submit/refusedField";

const refusal = (...fields: (string | number)[][]) => fields.map((loc) => ({ loc: ["body", ...loc], msg: "Input should be 'Full Service History'" }));

test("one refused field opens its step and names it in plain words", () => {
  expect(refusedField(refusal(["service_history"]))).toEqual({ step: 4, message: "Check the service history and try again." });
  expect(refusedField(refusal(["marked_panels", 2, "damage"]))).toEqual({ step: 3, message: "Check the damage and repairs and try again." });
});

test("several fields: the earliest step first, with every answer to check on it, each once", () => {
  expect(refusedField(refusal(["overall_condition"], ["vin"], ["make"], ["make_name"], ["mileage"])))
    .toEqual({ step: 1, message: "Check the VIN, make and current mileage and try again." });
});

test("a field nobody knows says so without the server's words, and another kind of error is left alone", () => {
  expect(refusedField(refusal(["constructor"]))).toEqual({ step: null, message: "Some details weren’t accepted. Check each step and try again." });
  for (const detail of ["Not found", null, undefined, [], { loc: ["vin"] }]) expect(refusedField(detail)).toBeNull();
});
