import { describe, expect, it } from "@jest/globals";
import { appendNewInspectionMarks, nextRequiredPhoto, validateInspectionMarks, PHOTO_GUIDANCE, formatInspectionConversation, INSPECTION_STAGES, validateInspectionResult, mergeReviewedInspectionMarks, readInspectionCues, parseInspectionCue, updateSpokenFindings, inspectionResumeContext, emptyInspectionCoverage } from "../src/features/submit/guidedInspection";
import { PHOTO_ORDER, needsDescription, panelError, type MarkedPanel } from "../src/features/submit/options";

it.each<[MarkedPanel, "note" | "other"]>([
  [{ panel: "bonnet", state: "Other", microns: null, other: "Check description 1" }, "other"],
  [{ panel: "body_other", state: "Other", microns: null, other: "Bonnet: Check description 2" }, "other"],
  [{ panel: "detail_other", state: "Other", microns: null, other: "Check description 1" }, "other"],
  [{ panel: "detail_valet", state: "Required", microns: null, note: " Check description 12 " }, "note"],
])("blocks submission of a reminder until it is edited (%j)", (mark, field) => {
  expect(needsDescription(mark)).toBe(true);
  expect(panelError([mark])).toMatch(/Describe the item/);
  expect(panelError([{ ...mark, [field]: "Polish required" }])).toBeNull();
});

it.each<MarkedPanel>([
  { panel: "bonnet", state: "Other", microns: null, other: "Check description 1" },
  { panel: "detail_valet", state: "Required", microns: null, note: "Check description 1" },
])("does not transfer a later price between unverified items on $panel", prior => {
  const result = mergeReviewedInspectionMarks([prior], [{ ...prior, recon_zar: 800 }]);
  expect(result.conflicts).toEqual([prior.panel]);
  expect(result.changed).toEqual([]);
  expect(result.marks).toEqual([prior]);
  expect(result.marks[0].recon_zar).toBeUndefined();
});

it("still adds a price when both descriptions identify the same verified item", () => {
  const prior = { panel: "bonnet", state: "Other", microns: null, other: "Badge missing" };
  const result = mergeReviewedInspectionMarks([prior], [{ ...prior, recon_zar: 800 }]);
  expect(result.changed).toEqual(["bonnet"]);
  expect(result.marks[0].recon_zar).toBe(800);
});

it("keeps unrelated numbered descriptions from separate dictations apart", () => {
  const prior = { panel: "body_other", state: "Other", other: "Check description 1", recon_zar: 500, microns: null };
  const result = mergeReviewedInspectionMarks([prior], [{ ...prior, recon_zar: 800 }]);
  expect(result.conflicts).toEqual([]);
  expect(result.marks[0]).toEqual(prior);
  expect(result.marks[1]).toMatchObject({ panel: "body_other_2", other: "Check description 2", recon_zar: 800 });
});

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
    [{ panel: "engine", state: "No issues found" }],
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
it("keeps photo guidance out of Ava and finishes only on the complete closing acknowledgement", () => {
  expect(INSPECTION_STAGES.map(s => s.title)).toEqual(["Bodywork", "Interior", "Tyres & rims", "Mechanical", "Detailing"]);
  const pending = readInspectionCues("", "Inspection fin");
  expect(pending.cues).toEqual([]);
  expect(readInspectionCues(pending.tail, "ished.").cues).toEqual([{ kind: "finish" }]);
  expect(readInspectionCues("", "Inspection finished? Was the inspection finished? Ready for your review.").cues).toEqual([]);
  expect(parseInspectionCue("Let's look at photos next.")).toBeNull();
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

it("recognizes complete natural navigation cues, never partial text", () => {
  const first = readInspectionCues("", "Moving to Inte");
  expect(first.cues).toEqual([]);
  expect(readInspectionCues(first.tail, "rior. Reviewed Interior.").cues).toEqual([
    { kind: "stage", stage: 1 }, { kind: "coverage", stage: 1, outcome: "reviewed" },
  ]);
  expect(parseInspectionCue("Skipping Tyres and rims for now.")).toEqual({ kind: "coverage", stage: 2, outcome: "skipped" });
  expect(parseInspectionCue("Would you like a damage photo of the left rear door?")).toBeNull();
  expect(parseInspectionCue("Would you like a damage photo of the door?")).toBeNull();
});
it("keeps provisional amounts per part and replaces corrected cost rather than doubling it", () => {
  const first = parseInspectionCue("Noted: left front door, scratches, R800.");
  const second = parseInspectionCue("Correction: left front door, scratches, 1,500 rand.");
  if (first?.kind !== "finding" || second?.kind !== "finding") throw new Error("Missing finding");
  const result = updateSpokenFindings(updateSpokenFindings([], first), second);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ panel: "left_front_door", state: "Scratches", recon_zar: 1500 });
  expect(parseInspectionCue("Noted: door, scratches, R800.")).toBeNull();
  expect(parseInspectionCue("Noted: engine, No issues found.")).toBeNull();
  expect(updateSpokenFindings(result, { kind: "withdraw", panel: "left_front_door" })).toEqual([]);
});
it("seeds a replacement session with speaker-separated in-form history and coverage", () => {
  const context = inspectionResumeContext("Dealer: Scratch on the bonnet.\nGuide: Noted: bonnet, scratches.", 1, emptyInspectionCoverage());
  expect(context.next_photo).toBeNull();
  expect(context.history).toEqual([{ role: "user", text: "Scratch on the bonnet." }, { role: "assistant", text: "Noted: bonnet, scratches." }]);
  expect(context.stage).toBe(1);
});

it("accepts conversational guided transitions and confirmations without mechanical announcements", () => {
  expect(parseInspectionCue("We've covered bodywork.")).toEqual({ kind: "coverage", stage: 0, outcome: "reviewed" });
  expect(parseInspectionCue("That's bodywork done.")).toEqual({ kind: "coverage", stage: 0, outcome: "reviewed" });
  expect(parseInspectionCue("Let's look at the interior next.")).toEqual({ kind: "stage", stage: 1 });
  expect(parseInspectionCue("We'll leave interior for now.")).toEqual({ kind: "coverage", stage: 1, outcome: "skipped" });
  expect(parseInspectionCue("Let's go back to bodywork.")).toEqual({ kind: "stage", stage: 0 });
  expect(parseInspectionCue("I've got the left front door down for scratches, 800 rand.")).toMatchObject({ kind: "finding", mark: { panel: "left_front_door", recon_zar: 800 } });
  expect(parseInspectionCue("I'll change the left front door to scratches, 1500 rand.")).toMatchObject({ kind: "finding", correction: true, mark: { recon_zar: 1500 } });
  expect(parseInspectionCue("I'll remove the left front door finding.")).toEqual({ kind: "withdraw", panel: "left_front_door" });
});

it("fills unoccupied Other slots across dictations, avoiding photos and never doubling a repeated cost", () => {
  const prior = [{ panel: "body_other", state: "Other", other: "Front badge missing", recon_zar: 1000, microns: null }];
  const additions = [
    { panel: "body_other", state: "Other", other: "Aerial broken", recon_zar: 350 },
    { panel: "body_other_2", state: "Other", other: "front badge missing", recon_zar: 1000 },
    { panel: "mechanical_other", state: "Other", other: "Major service requested" },
    { panel: "boot", state: "Other", other: "Badge missing", recon_zar: 1000 },
  ];
  const photos = { body_other_2__2: "retained" };
  const result = mergeReviewedInspectionMarks(prior, additions, photos);
  expect(result.marks[0]).toEqual(prior[0]);
  expect(result.marks[1]).toMatchObject({ panel: "body_other_3", other: "Aerial broken", recon_zar: 350 });
  expect(result.marks[2].recon_zar).toBeUndefined();
  expect(result.marks[3]).toMatchObject({ panel: "boot", other: "Badge missing", recon_zar: 1000 });
  expect(result.conflicts).toEqual([]);
  expect(mergeReviewedInspectionMarks(result.marks, additions, photos).marks).toEqual(result.marks);
  expect(mergeReviewedInspectionMarks(prior, [{ ...prior[0], recon_zar: 750 }]).conflicts).toEqual(["body_other"]);
});
