/** #1397: a site that lists a body as its own model is searched under that model when the derivative names it. */
import { siteNames } from "@/src/features/vehicle/liveListingsNames";

describe("body styles listed as their own model", () => {
  it("an E 220d Cabriolet is searched as WeBuyCars' E Class Cabriolet", () => {
    expect(siteNames("webuycars", "Mercedes-Benz", "E CLASS 2002 - ON / CLS", "E 220d CABRIOLET")?.model).toBe("E Class Cabriolet");
    expect(siteNames("carscoza", "Mercedes-Benz", "E CLASS 2002 - ON / CLS", "E 220d CABRIOLET")?.model).toBe("E Class Cabriolet");
  });
  it("a coupe gets the site's coupe model", () => {
    expect(siteNames("webuycars", "Mercedes-Benz", "C-CLASS", "C 200 COUPE AMG LINE")?.model).toBe("C Class Coupe");
  });
  it("a derivative naming no body keeps the plain model, and a word that only starts a model name never counts", () => {
    expect(siteNames("webuycars", "Mercedes-Benz", "E-CLASS", "E 220d AVANTGARDE")?.model).toBe("E Class");
    // "E Class E..." must not become "E Class Estate" by a prefix guess.
    expect(siteNames("webuycars", "Mercedes-Benz", "E-CLASS", "E 200 E")?.model).toBe("E Class");
  });
});
