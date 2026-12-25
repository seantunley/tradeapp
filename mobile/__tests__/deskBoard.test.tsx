/** The Trading desk's board on a computer (#1544). */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { render, screen } from "@testing-library/react-native";

import { boardScale, changeText, GivingCells, ReceivingCells } from "@/src/redesign/trading-desk/BoardRow";
import { deskMark, type DeskCar, type PriceCount } from "@/src/redesign/trading-desk/model";
import { linePosition, ValueLine } from "@/src/redesign/trading-desk/ValueLine";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const now = Date.parse("2026-12-10T14:48:00Z");
const car: DeskCar = { id: "c1", reference: "TA-00001", year: 2022, make_name: "BMW", model_name: "320d", mileage: 48200,
  open_until: "2026-12-10T20:48:00Z", ...{ tu_values_trade: 400000, tu_values_retail: 460000 } };

describe("the value line", () => {
  it("has one scale for every car and keeps a far cover on the line", () => {
    expect(linePosition(400000, 400000)).toBeCloseTo(linePosition(90000, 90000));
    expect(linePosition(100000, 400000)).toBe(0);
    expect(linePosition(900000, 400000)).toBe(100);
  });

  it("says its covers in words, and names an estimate as one", async () => {
    await render(<ValueLine amounts={[[380000, 1], [435000, 1]]} trade={400000} retail={null} estimate />);
    expect(screen.getAllByTestId("value-line-cover")).toHaveLength(2);
    expect(screen.getByLabelText("2 covers from R 380 000 to R 435 000, against estimated trade R 400 000")).toBeTruthy();
    expect(screen.queryByTestId("value-line-retail")).toBeNull();
    expect(screen.queryByTestId("value-line-tied")).toBeNull();
  });

  it("says which price several covers share", async () => {
    const line = (amounts: PriceCount[]) => <ValueLine amounts={amounts} trade={400000} retail={null} />;
    const view = await render(line([[400000, 2], [410000, 1]]));
    expect(screen.getAllByTestId("value-line-cover")).toHaveLength(2);
    expect(screen.getByTestId("value-line-tied")).toHaveTextContent("2");
    expect(screen.getByLabelText("3 covers from R 400 000 to R 410 000, 2 of them at R 400 000, against trade R 400 000")).toBeTruthy();
    await view.rerender(line([[400000, 1], [410000, 2]]));
    expect(screen.getByLabelText("3 covers from R 400 000 to R 410 000, 2 of them at R 410 000, against trade R 400 000")).toBeTruthy();
    await view.rerender(line([[400000, 2]]));
    expect(screen.getByLabelText("2 covers at R 400 000, against trade R 400 000")).toBeTruthy();
  });
});

describe("a receiving row", () => {
  const covered: DeskCar = { ...car, open_cover_count: 2, open_amounts: [[425000, 1], [440000, 1]], top: { amount: 440000, dealer: "Ocean View Motors" },
    latest: { kind: "raised", at: "2026-12-10T12:42:00Z", previous: 425000, amount: 440000, dealer: "Ocean View Motors" } };

  it("shows the covers, the highest, the last change and the closing time", async () => {
    await render(<ReceivingCells car={covered} now={now} />);
    for (const text of ["2022 BMW 320d", "2 covers", "+10.0%", "R 440 000", "Raised R 15 000", "2h ago · Ocean View Motors", "6h"])
      expect(screen.getByText(text)).toBeTruthy();
  });

  it("shows when the comparison uses an estimate, and only then", async () => {
    const view = await render(<ReceivingCells car={covered} now={now} />);
    expect(screen.queryByText("Estimated trade")).toBeNull();
    const estimated = { ...covered, ...{ tu_values_trade: null, tu_values_retail: null, value_estimate: { trade: 400000, retail: 460000, answered: true } } };
    await view.rerender(<ReceivingCells car={estimated} now={now} />);
    expect(screen.getByText("Estimated trade")).toBeTruthy();
    expect(screen.getByText("+10.0%")).toBeTruthy();
  });

  it("draws no line without a trade value", async () => {
    await render(<ReceivingCells car={{ ...covered, ...{ tu_values_trade: null, tu_values_retail: null } }} now={now} />);
    expect(screen.queryByTestId("value-line")).toBeNull();
    expect(screen.getByText("No trade value")).toBeTruthy();
  });
});

describe("a giving row", () => {
  it("never shows another dealer's cover, even if one were sent", async () => {
    await render(<GivingCells car={{ ...car, can_place_cover: true, open_amounts: [[411111, 1]], top: { amount: 411111, dealer: "Metro" } }} now={now} />);
    expect(screen.getByText("Give cover")).toBeTruthy();
    expect(screen.queryByText("R 411 111")).toBeNull();
    expect(screen.queryByTestId("value-line")).toBeNull();
  });

  it("shows the dealer's own cover against trade", async () => {
    await render(<GivingCells car={{ ...car, can_place_cover: true, my_cover: { price_zar: 380000, status: "active" } }} now={now} />);
    expect(screen.getByText("R 380 000")).toBeTruthy();
    expect(screen.getByText("−5.0%")).toBeTruthy();
    expect(screen.queryByText("Give cover")).toBeNull();
  });
});

it("marks a car as changed only when its covers change", () => {
  expect(deskMark({ ...car, mileage: 1 })).toBe(deskMark(car));
  expect(deskMark({ ...car, open_cover_count: 1 })).not.toBe(deskMark(car));
});

it("words a change in rand, and keeps the rows' shape in a small window", () => {
  expect(changeText({ kind: "placed", at: "", amount: 90000 })).toBe("New R 90 000");
  expect(changeText({ kind: "reduced", at: "", amount: 80000, previous: 90000 })).toBe("Reduced R 10 000");
  expect([1100, 1440, 1920].map((width) => boardScale(width))).toEqual([0.9, 1, 1]);
  expect(boardScale(1300)).toBe(0.9);
  expect(boardScale(1300, 56)).toBe(1); // a collapsed menu leaves the board more room (#1551)
});
