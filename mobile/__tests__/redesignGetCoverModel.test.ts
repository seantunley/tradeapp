/** Get cover and Submit in the Car Feed look (#483): the VIN rules, the live feed column and the step lists. */
import { describe, expect, it } from "@jest/globals";

import { feedLeft, vinCheck } from "@/src/redesign/getcover/model";
import { DSTEPS, STEPS, stepsFor } from "@/src/redesign/submit/model";
import { isVin } from "@/src/utils/vin";

const VIN = "AHTKB3CD802719466";

describe("Enter it yourself", () => {
  it("goes on with a registration alone, or a 17-character VIN without I, O or Q", () => {
    expect(vinCheck("CA 482-913", "").ok).toBe(true);
    expect(vinCheck("CA 4", "").ok).toBe(false);
    expect(vinCheck("", VIN).ok).toBe(true);
    expect(vinCheck("", "ahtkb3cd8027 19466").vin).toBe(VIN); // upper case, spaces dropped
    expect(vinCheck("CA 482-913", VIN.slice(0, 16)).ok).toBe(false); // a VIN typed must be whole
  });
  it("says what's wrong with the VIN as it is typed", () => {
    expect(vinCheck("", "AHTK").hint).toBe("4 of 17 characters");
    const bad = vinCheck("", `${VIN.slice(0, 16)}O`);
    expect(bad).toMatchObject({ ok: false, error: true, hint: "VINs never use I, O or Q. Check for 1 and 0." });
    expect(vinCheck("", `${VIN}1`).error).toBe(true); // too long
    expect(vinCheck("", `${VIN.slice(0, 16)}!`)).toMatchObject({ ok: false, error: true });
  });
});

describe("Enter it yourself and the one VIN rule (#456)", () => {
  it("goes on exactly when the shared rule passes", () => {
    for (const v of [VIN, VIN.toLowerCase(), ` ${VIN.slice(0, 8)} ${VIN.slice(8)} `, VIN.slice(0, 16), `${VIN.slice(0, 16)}I`, `${VIN.slice(0, 16)}ß`]) {
      expect(vinCheck("", v).ok).toBe(isVin(v));
    }
  });
});

describe("steps", () => {
  it("run Vehicle, Photos, Recon, Service, Condition, with a separate review on the desktop", () => {
    expect(stepsFor(false)).toBe(STEPS);
    expect(stepsFor(true)).toBe(DSTEPS);
    expect(STEPS).toEqual(["Vehicle", "Photos", "Recon", "Service history & plans", "Condition & submit"]);
    expect(DSTEPS).toEqual(["Vehicle", "Photos", "Recon", "Service history & plans", "Condition", "Review & submit"]);
  });
});

describe("live feed column", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  it("counts down, then says the car is out of the feed", () => {
    expect(feedLeft("2026-12-13T12:00:00Z", now)).toBe("6d 0h left");
    expect(feedLeft("2026-12-07T17:30:00Z", now)).toBe("5h left");
    expect(feedLeft("2026-12-07T11:00:00Z", now)).toBe("Covers closed");
    expect(feedLeft(null, now)).toBe("—");
  });
});
