/** Money boxes (#1499): cents typed or pasted are never read as rands. */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React, { useState } from "react";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const { parseRand, typedRand } = require("@/src/redesign/format");
const { RandField } = require("@/src/redesign/ui");
const { MyOffer } = require("@/src/redesign/vehicle/parts");

describe("parseRand", () => {
  it.each([
    ["250000.50", 250000], ["R 250 000,00", 250000], ["250,000.50", 250000], ["250000,5", 250000], ["250000.", 250000],
    ["250,000", 250000], ["1,250,000", 1250000], ["R 1 250 000", 1250000], ["250000", 250000], ["", null], ["R ", null],
  ])("%s is R %s", (text, rands) => { expect(parseRand(text)).toBe(rands); });

  it("keeps the cents in view while an amount is typed, regrouped", () => {
    expect(typedRand("250000.5")).toBe("250 000.5");
    expect(typedRand("1 250,000")).toBe("1 250 000"); // a thousands group typed with commas
    expect(typedRand("")).toBe("");
  });
});

/** Type one key at a time, as a keyboard does: each key is added to what the box shows. */
async function type(testID: string, keys: string) {
  for (const key of keys) await fireEvent.changeText(screen.getByTestId(testID), screen.getByTestId(testID).props.value + key);
}

it("a cover, agreed price or external amount typed with cents stays that many rands", async () => {
  let amount: number | null = null;
  function Box() {
    const [value, setValue] = useState<number | null>(null);
    React.useEffect(() => { amount = value; });
    return <RandField testID="amount" value={value} onValue={setValue} />;
  }
  await render(<Box />);
  await type("amount", "250000.50");
  expect(screen.getByTestId("amount").props.value).toBe("250 000.50");
  expect(amount).toBe(250000);
  await fireEvent(screen.getByTestId("amount"), "blur");
  expect(screen.getByTestId("amount").props.value).toBe("250 000"); // what will be sent
  await fireEvent.changeText(screen.getByTestId("amount"), "R 300 000,00"); // pasted
  expect(amount).toBe(300000);
  await fireEvent.changeText(screen.getByTestId("amount"), "");
  expect(amount).toBeNull();
});

it("My Offer typed with cents stays that many rands", async () => {
  function Offer() {
    const [text, onChange] = useState("");
    return <MyOffer x={{ canEdit: true, outcome: { saving: false }, offer: { text, onChange, dirty: true, save: jest.fn(), reset: jest.fn() } }} />;
  }
  await render(<Offer />);
  await type("my-offer", "185000,50");
  expect(screen.getByTestId("my-offer").props.value).toBe("185 000,50");
  expect(parseRand(screen.getByTestId("my-offer").props.value)).toBe(185000);
});
