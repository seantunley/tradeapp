/** #1397: WeBuyCars files open-top cars under a model of their own; the derivative's body word picks it. */
import { describe, expect, it } from "@jest/globals";
import { siteNames } from "@/src/features/vehicle/liveListingsNames";

describe("open-top cars listed as their own model", () => {
  it("an E 220d Cabriolet is searched as WeBuyCars' E Class Cabriolet", () => {
    expect(siteNames("webuycars", "Mercedes-Benz", "E CLASS 2002 - ON / CLS", "E 220d CABRIOLET")?.model).toBe("E Class Cabriolet");
    expect(siteNames("carscoza", "Mercedes-Benz", "E CLASS 2002 - ON / CLS", "E 220d CABRIOLET")?.model).toBe("E-Class"); // no model of its own there
  });
  it("a Cabrio or Convertible gets the site's own spelling", () => {
    expect(siteNames("webuycars", "Mini", "COOPER", "COOPER S CABRIO")?.model).toBe("Cooper Convertible");
    expect(siteNames("webuycars", "Mercedes-Benz", "E-CLASS", "E 300 CONVERTIBLE")?.model).toBe("E Class Cabriolet");
  });
  it("coupes, sedans and other words keep the plain model (current ones are filed there)", () => {
    expect(siteNames("webuycars", "Mercedes-Benz", "C-CLASS", "C 200 COUPE AMG LINE")?.model).toBe("C Class");
    expect(siteNames("webuycars", "Mercedes-Benz", "E-CLASS", "E 220d SEDAN")?.model).toBe("E Class");
    expect(siteNames("webuycars", "Mercedes-Benz", "E-CLASS", "E 200 E")?.model).toBe("E Class");
    // Multi-word bodies such as Gran Coupe are out of scope: coupe words keep the plain model (see the doc).
    expect(siteNames("webuycars", "BMW", "4 SERIES", "420d GRAN COUPE M SPORT")?.model).toBe("4 Series");
  });
});
