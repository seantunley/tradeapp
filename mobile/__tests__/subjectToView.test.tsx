/** #1330: a car loaded as "Vehicle unseen" shows only "Subject to View" in its condition and recon sections. */
import { expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import React from "react";

import { ConditionService, Recon } from "@/src/redesign/give/DetailSections";

const car = {
  overall_condition: "Very good", cosmetic_condition: 9, service_history: "Full, with agents",
  reconditioning_items: [{ category: "Tyres", area: "Front pair", amount_zar: 3000 }],
};

it.each([true, false])("condition and recon hold only Subject to View for an unseen car (compact %s)", async (compact) => {
  await render(<><ConditionService sub={{ ...car, unseen: true }} compact={compact} /><Recon sub={{ ...car, unseen: true }} compact={compact} /></>);
  expect(screen.getAllByText("Subject to View")).toHaveLength(2);
  for (const gone of ["Very good", "Tyres", "R 3 000", "9/10"]) expect(screen.queryByText(gone, { exact: false })).toBeNull();
});

it("a seen car still shows its condition and recon", async () => {
  await render(<><ConditionService sub={car} compact /><Recon sub={car} compact /></>);
  expect(screen.queryByText("Subject to View")).toBeNull();
  expect(screen.getByText("Tyres", { exact: false })).toBeTruthy();
});
