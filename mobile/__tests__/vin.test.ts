/** #456: a wrong VIN never moves forward; one not yet known (empty or TBC) does. */
import { describe, expect, it } from "@jest/globals";

import { isVin, typedVin, vinProblem, VIN_RULE } from "@/src/utils/vin";

describe("VIN check", () => {
  it("takes 17 letters and digits, without I, O or Q, ignoring spaces and case", () => {
    expect(isVin("AHTKB3CD702614573")).toBe(true);
    expect(typedVin(" ahtkb3cd70 2614573 ")).toBe("AHTKB3CD702614573");
    expect(isVin(" ahtkb3cd70 2614573 ")).toBe(true);
    for (const bad of ["AHTKB3CD70261457", "AHTKB3CD7026145731", "AHTKB3CD70261457I", "AHTKB3CD7026145O3", "AHTKB3CD70261457Q", "AHT-B3CD702614573"]) {
      expect(isVin(bad)).toBe(false);
      expect(vinProblem(bad)).toBe(VIN_RULE);
    }
  });

  it("lets a VIN not yet known through", () => {
    expect(vinProblem("")).toBeNull();
    expect(vinProblem("TBC")).toBeNull();
    expect(vinProblem(null)).toBeNull();
    expect(vinProblem("AHTKB3CD702614573")).toBeNull();
  });
});
