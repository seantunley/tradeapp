/** Condition & recon by section: a total each, opened to its lines (#1589). */
import { expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { reconSections } from "@/src/redesign/ReconSections";
import { Recon } from "@/src/redesign/give/DetailSections";
import { reconRand } from "@/src/redesign/format";
import { ReconTab } from "@/src/redesign/vehicle/Tabs";

const items = [
  { category: "Bodywork", label: "Bodywork", body_panel: "front_bumper", area: "Panel · Front bumper", amount_zar: 3100 },
  { category: "Mechanical", area: "Gearbox · mount", amount_zar: 5000 },
  { category: "Bodywork", label: "Bodywork", body_panel: "bonnet", area: "Panel · Bonnet", amount_zar: 5200.5 },
  { category: "Valet", body_panel: "detail_polish", area: "Detailing · Polish", amount_zar: 650 },
  { category: "Valet", amount_zar: 850 },
  { category: "Tyres", amount_zar: 1200 },
  { label: "Dent", amount_zar: null },
];

it("groups the lines, keeps every rand and names each part once", () => {
  expect(reconSections(items)).toEqual([
    { name: "Bodywork", total: 8300.5, lines: [{ name: "Front bumper", amount: 3100 }, { name: "Bonnet", amount: 5200.5 }] },
    { name: "Mechanical", total: 5000, lines: [{ name: "Gearbox · mount", amount: 5000 }] },
    { name: "Detailing", total: 1500, lines: [{ name: "Polish", amount: 650 }, { name: "Valet", amount: 850 }] },
    { name: "Tyres", total: 1200, lines: [{ name: "", amount: 1200 }] },
    { name: "Dent", total: 0, lines: [{ name: "", amount: 0 }] },
  ]);
});

it.each([["the car page", <ReconTab key="t" items={items} condition="Good" compact />], ["Give cover", <Recon key="r" sub={{ reconditioning_items: items }} />]])(
  "shows totals first on %s, and opens a section to its parts", async (_where, view) => {
    await render(view);
    expect(screen.getByLabelText("Bodywork, R 8 300.50").props.accessibilityState.expanded).toBe(false);
    expect(screen.queryByText("Front bumper")).toBeNull();
    await fireEvent.press(screen.getByTestId("recon-section-Bodywork"));
    expect(screen.getByLabelText("Bodywork, R 8 300.50").props.accessibilityState.expanded).toBe(true);
    expect(screen.getByText("Front bumper")).toBeTruthy();
    expect(screen.queryByText("Polish")).toBeNull();
    expect(screen.getByTestId("recon-section-Tyres").props.accessibilityRole).toBeUndefined(); // nothing more to show
  });

it("shows the card's total to the cent, as its one section does", async () => {
  await render(<Recon sub={{ reconditioning_items: [items[2]] }} />);
  expect(screen.getAllByText("R 5 200.50")).toHaveLength(2);
  expect(reconRand(5200)).toBe("R 5 200");
});
