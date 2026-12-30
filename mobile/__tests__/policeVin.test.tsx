/** The Police Assigned VIN badge and note (#1632): only on a VIN that starts with AAPV. */
import { expect, test } from "@jest/globals";
import { render } from "@testing-library/react-native";
import React from "react";

import { PoliceVin } from "@/src/redesign/PoliceVin";

test("a car with a VIN the police gave it says so, and what its reports may miss", async () => {
  const { getByText } = await render(<PoliceVin vin=" aapv 0000000000000" />);
  getByText("Police Assigned VIN");
  getByText(/Reports on it may not show history recorded under its original VIN/);
});

test.each(["AAVZZZ6RZHU000001", "WVWAAPV0000000000", "TBC", "", null, undefined])("nothing for %s", async vin => {
  expect((await render(<PoliceVin vin={vin} />)).toJSON()).toBeNull();
});
