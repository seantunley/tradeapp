/** #1606: on a phone app the status filter shows its words, never the keys it filters by, and In progress is not a blank row. */
import { afterEach, expect, jest, test } from "@jest/globals";
import React, { useState } from "react";
import { Platform } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { SelectBox } from "@/src/redesign/give/SelectBox";

const chosen = jest.fn();
function Filter() {
  const [value, setValue] = useState<string | null>(null);
  return <SelectBox name="Valuation status" label="In progress · 4" value={value} testID="status"
    options={[{ value: "done", label: "Deal done · 2" }, { value: "nodeal", label: "No deal · 1" }]}
    onChange={(v) => { chosen(v); setValue(v); }} />;
}
const shown = () => screen.getByTestId("status").props.accessibilityValue.text;
/** Open the wheel, tap a row, then Done. */
const pick = async (row: string) => {
  await act(async () => { fireEvent.press(screen.getByTestId("status")); });
  expect(screen.queryByText("done")).toBeNull();
  expect(screen.queryByText("nodeal")).toBeNull();
  const rows = screen.getAllByText(row);
  await act(async () => { fireEvent.press(rows[rows.length - 1]); }); // the field above can show the same words
  await act(async () => { fireEvent.press(screen.getByText("DONE")); });
};

afterEach(() => { jest.restoreAllMocks(); chosen.mockClear(); });

for (const os of ["ios", "android"] as const) {
  test(`${os}: every status reads as words, and In progress comes back`, async () => {
    jest.replaceProperty(Platform, "OS", os);
    await render(<Filter />);
    expect(shown()).toBe("In progress · 4");
    await pick("Deal done · 2");
    expect(shown()).toBe("Deal done · 2");
    await pick("No deal · 1");
    expect(shown()).toBe("No deal · 1");
    await pick("In progress · 4");
    expect(shown()).toBe("In progress · 4");
    expect(chosen.mock.calls).toEqual([["done"], ["nodeal"], [null]]);
  });
}
