import { carName, modelLabel } from "@/src/utils/carName";

describe("car names (#529)", () => {
  it("drops the catalogue's production years from the model", () => {
    expect(modelLabel("RANGER 2007 - 2022")).toBe("RANGER");
    expect(modelLabel("RANGER 2007 -")).toBe("RANGER");
    expect(modelLabel("HILUX 2016 ON")).toBe("HILUX");
    expect(modelLabel("POLO (2018 - )")).toBe("POLO");
    expect(modelLabel("3 SERIES")).toBe("3 SERIES");
    expect(modelLabel(null)).toBe("");
  });

  it("names the model once when the derivative already starts with it", () => {
    expect(carName(2021, "SUZUKI", "JIMNY", "JIMNY 1.5 GLX")).toBe("2021 SUZUKI JIMNY 1.5 GLX");
    expect(carName(2021, "Ford", "RANGER 2007 - 2022", "RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C")).toBe(
      "2021 Ford RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C",
    );
    expect(carName(2020, "Toyota", "Hilux", "2.8 GD-6 Raider")).toBe("2020 Toyota Hilux 2.8 GD-6 Raider");
    expect(carName(2021, "Ford", "RANGER 2007 - 2022")).toBe("2021 Ford RANGER");
    expect(carName(null, "BMW", "X5", "X50I")).toBe("BMW X5 X50I"); // a different word, not the model repeated
  });
});
