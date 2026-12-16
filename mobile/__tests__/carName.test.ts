import { describe, expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";

import { siteNames } from "@/src/features/vehicle/liveListingsNames";
import { carName, carNameParts, modelLabel, modelName } from "@/src/utils/carName";

describe("car names (#529)", () => {
  it("drops the catalogue's production years from the model", () => {
    expect(modelLabel("RANGER 2007 - 2022")).toBe("RANGER");
    expect(modelLabel("RANGER 2007 -")).toBe("RANGER");
    expect(modelLabel("HILUX 2016 ON")).toBe("HILUX");
    expect(modelLabel("POLO (2018 - )")).toBe("POLO");
    expect(modelLabel("ACCENT 2000 - ON")).toBe("ACCENT"); // real catalogue forms (#530 review)
    expect(modelLabel("CIVIC 5Dr 2006 - ON")).toBe("CIVIC 5Dr");
    expect(modelLabel("BT-50 - 2021 ON")).toBe("BT-50");
    expect(modelLabel("E CLASS 2002 - ON / CLS")).toBe("E CLASS / CLS");
    expect(modelLabel("DAILY 1995 - CURRENT")).toBe("DAILY");
    expect(modelLabel("CL 2000")).toBe("CL 2000"); // a bare number is part of the name
    expect(modelLabel("3 SERIES")).toBe("3 SERIES");
    expect(modelLabel(null)).toBe("");
  });

  it("names the model once when the derivative already starts with it", () => {
    expect(carNameParts(2021, "Toyota", "FORTUNER 2016 ON", "FORTUNER 2.8GD-6 4X4 A/T")).toEqual({
      yearAndMake: "2021 Toyota",
      modelAndDerivative: "FORTUNER 2.8GD-6 4X4 A/T",
    });
    expect(carName(2021, "SUZUKI", "JIMNY", "JIMNY 1.5 GLX")).toBe("2021 SUZUKI JIMNY 1.5 GLX");
    expect(carName(2021, "Ford", "RANGER 2007 - 2022", "RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C")).toBe(
      "2021 Ford RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C",
    );
    expect(carName(2020, "Toyota", "Hilux", "2.8 GD-6 Raider")).toBe("2020 Toyota Hilux 2.8 GD-6 Raider");
    expect(carName(2021, "Ford", "RANGER 2007 - 2022")).toBe("2021 Ford RANGER");
    expect(carName(null, "BMW", "X5", "X50I")).toBe("BMW X5 X50I"); // a different word, not the model repeated
    expect(carName(2021, "Abarth", "124", "ABARTH 124 1.4T SPIDER")).toBe("2021 Abarth 124 1.4T SPIDER");
  });
});

// The cases the backend checks too: one set of naming rules.
const shared: { cases: [number | null, string, string, string | null, string][]; models: [string, string | null, string, string][] } =
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "backend", "tests_docstore", "fixtures", "car_names.json"), "utf8"));

describe("the shared cases (#662)", () => {
  it.each(shared.cases)("%s %s %s / %s", (year, make, model, derivative, expected) => {
    expect(carName(year, make, model, derivative)).toBe(expected);
  });
  it("a model naming two is the one the derivative names; the listings picker uses the same rule", () => {
    expect(modelLabel("POLO PLAYA / POLO", "POLO 2.0 GTI DSG")).toBe("POLO");
    expect(siteNames("webuycars", "Volkswagen", "POLO PLAYA / POLO", "POLO 2.0 GTI DSG (147KW)")?.model).toBe("Polo");
  });
});

describe("a leading make on the derivative (#663 review)", () => {
  it("is read past when matching the halves of a model naming two, as the backend does", () => {
    expect(modelLabel("500/695", "ABARTH 695 1.4T BIPOSTO", "Abarth")).toBe("695");
    expect(modelLabel("500/695", "ABARTH 595 1.4T", "Abarth")).toBe("500/695"); // names neither: kept whole
    expect(carName(2020, "Abarth", "500/695", "ABARTH 595 1.4T")).toBe("2020 Abarth 500/695 595 1.4T");
  });
});

describe("the model on its own (#1020)", () => {
  it.each(shared.models)("%s / %s (%s) is %s", (model, derivative, make, expected) => {
    expect(modelName(model, derivative, make)).toBe(expected);
  });
  it("leaves the label the searches use unchanged", () => {
    expect(modelLabel("GOLF 4 / 5 / 6/ 7/ 8", "GOLF VII 1.4 TSI")).toBe("GOLF 4 / 5 / 6/ 7/ 8");
  });
});
