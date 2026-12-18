import { describe, expect, it } from "@jest/globals";
import { appendNewInspectionMarks, nextRequiredPhoto, validateInspectionMarks, PHOTO_GUIDANCE, formatInspectionConversation, requestsPhoto, validateInspectionResult, mergeReviewedInspectionMarks } from "../src/features/submit/guidedInspection";
import { PHOTO_ORDER } from "../src/features/submit/options";

describe("guided inspection", () => {
  it("guides all six slots and advances only after a photo exists", () => {
    expect(Object.keys(PHOTO_GUIDANCE)).toHaveLength(6);
    expect(nextRequiredPhoto({})?.key).toBe("front_quarter");
    expect(nextRequiredPhoto({ front_quarter: "photo" })?.key).toBe("front");
    expect(nextRequiredPhoto(Object.fromEntries(PHOTO_ORDER.map(p => [p.key, "photo"])))).toBeNull();
  });
  it("accepts observations for body, interior and mechanical without inventing costs", () => {
    const values = validateInspectionMarks([
      { panel: "left_front_fender", state: "Dents", recon_zar: 1200 },
      { panel: "dashboard", state: "Cracked" },
      { panel: "engine", state: "Oil leak" },
      { panel: "left_front_tyre", state: "Uneven wear", tread_mm: 2.5 },
    ]);
    expect(values[0].recon_zar).toBe(1200);
    expect(values[1].recon_zar).toBeUndefined();
    expect(values[2].state).toBe("Oil leak");
    expect(values[3].tread_mm).toBe(2.5);
  });
  it("rejects invalid observations", () => { for (const value of [
    [{ panel: "unknown", state: "Dents" }],
    [{ panel: "engine", state: "Dents" }],
    [{ panel: "engine", state: "Oil leak", recon_zar: -5 }],
    [{ panel: "engine", state: "Other" }],
    [{ panel: "engine", state: "No issues found", additional_states: ["Oil leak"] }],
    [{ panel: "engine", state: "Oil leak", tread_mm: 4 }],
    [{ panel: "engine", state: "Oil leak" }, { panel: "engine", state: "Smoke" }],
  ]) expect(() => validateInspectionMarks(value)).toThrow(); });
  it("never replaces an existing dealer assessment", () => {
    const existing = [{ panel: "engine", state: "Smoke", microns: null, recon_zar: 700 }];
    expect(appendNewInspectionMarks(existing, [{ panel: "engine", state: "Oil leak" }])).toEqual(existing);
  });
});

it("keeps guide questions and dealer answers in separate timed turns", () => {
  expect(formatInspectionConversation([
    { speaker: "guide", delta: "Does the left front door have scratches?", startMs: 0, endMs: 1000, session: 1 },
    { speaker: "dealer", delta: "Yes,", startMs: 1200, endMs: 1400, session: 1 },
    { speaker: "dealer", delta: " and a valet.", startMs: 1400, endMs: 1800, session: 1 },
  ])).toBe("Guide: Does the left front door have scratches?\nDealer: Yes, and a valet.");
});
it("maps confirmed scratches and detailing to the real form, preserving notes", () => {
  const result = validateInspectionResult({ marks: [
    { panel: "left_front_door", state: "Scratches" },
    { panel: "detail_valet", state: "Required", note: "Full clean" },
  ], unresolved: ["Which bumper?"] });
  expect(appendNewInspectionMarks([], result.marks.map(({ microns, ...m }) => m))).toEqual(result.marks);
  expect(result.marks[1].note).toBe("Full clean");
  expect(result.unresolved).toEqual(["Which bumper?"]);
});
it("only recognizes an explicit request for the current required view", () => {
  expect(requestsPhoto("Please take the front quarter photo.", "front_quarter")).toBe(true);
  expect(requestsPhoto("Please take the front quarter photo.", "front")).toBe(false);
  expect(requestsPhoto("Please take the driver's side photo.", "driver_side")).toBe(true);
  expect(requestsPhoto("Please take the driver’s side photo.", "driver_side")).toBe(true);
  expect(requestsPhoto("Please take the passenger’s side photo.", "passenger_side")).toBe(true);
  expect(requestsPhoto("The rear photo looks nice.", "rear")).toBe(false);
});

it("adds compatible spoken damage to an existing marked panel and preserves manual costs", () => {
  const prior = [{ panel: "left_front_door", state: "Dents", microns: 110, recon_zar: 600 }];
  const result = mergeReviewedInspectionMarks(prior, [{ panel: "left_front_door", state: "Scratches" }, { panel: "detail_polish", state: "Required" }]);
  expect(result.marks[0]).toMatchObject({ state: "Dents", additional_states: ["Scratches"], microns: 110, recon_zar: 600 });
  expect(result.marks[1].panel).toBe("detail_polish");
  expect(result.conflicts).toEqual([]);
  const conflicting = mergeReviewedInspectionMarks(prior, [{ panel: "left_front_door", state: "Scratches", recon_zar: 900 }]);
  expect(conflicting.marks).toEqual(prior);
  expect(conflicting.conflicts).toEqual(["left_front_door"]);
});
