import { describe, expect, it } from "@jest/globals";
import { appendNewInspectionMarks, nextRequiredPhoto, validateInspectionMarks, PHOTO_GUIDANCE } from "../src/features/submit/guidedInspection";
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
