/** #1593: for admins only, the month of the TransUnion guide a value is from, and the guide in use. */
import { expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import fs from "fs";
import React from "react";

import { Overview } from "@/src/features/admin-overview/Overview";
import { guideMonth, tuGuide } from "@/src/features/vehicle/tuAnswer";

jest.mock("@/src/features/admin-overview/Activity", () => ({ Activity: () => null }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false }) }));

it("names the guide a car's value is from", () => {
  expect(guideMonth("2027-01")).toBe("January 2027");
  for (const bad of [null, undefined, "", "2027-13", "2027-00", "2027"]) expect(guideMonth(bad)).toBeNull();
  expect(tuGuide({ tu_values_trade: 584100, tu_values_guide: "2027-01", tu_values_fetched_at: "2026-12-28T09:00:00+00:00" })).toBe("January 2027 guide");
  // Before the month was kept, the server only ever asked for the calendar month's guide.
  expect(tuGuide({ tu_values_trade: 589900, tu_values_fetched_at: "2026-12-28T09:00:00+00:00" })).toBe("December 2026 guide");
});

it("says nothing for an estimate, or for a car without a value", () => {
  expect(tuGuide({ value_estimate: { trade: 600000 }, tu_values_guide: "2027-01" })).toBeNull();
  expect(tuGuide({ tu_values_fetched_at: "2026-12-28T09:00:00+00:00" })).toBeNull();
  expect(tuGuide(null)).toBeNull();
});

it("is never on a dealer's screen, nor is the adjusted price (owner, 28 December 2026, #1595)", () => {
  const dealer = ["src/redesign", "src/features/submit"].flatMap(function files(at: string): string[] {
    return fs.readdirSync(at, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? files(`${at}/${f.name}`) : /\.tsx?$/.test(f.name) ? [`${at}/${f.name}`] : []);
  });
  expect(dealer.length).toBeGreaterThan(50);
  expect(dealer.filter((f) => /tuGuide\(|guideMonth\(|tu_values_guide|tu_values_adjusted/.test(fs.readFileSync(f, "utf8")))).toEqual([]);
});

const cockpit = (guideInUse: unknown): any => ({
  counts: { live: 0, no_outcome: 0, done: 0, nodeal: 0, archived: 0, attention: 0 }, reasons: { no_value: 0, check: 0 }, guideInUse,
  setView: jest.fn(), setQueueState: jest.fn(), setSearch: jest.fn(), setSelectedId: jest.fn(), loadMtd: jest.fn(), exportCsv: jest.fn(), loadList: jest.fn(),
});

it("shows an admin the guide in use, and since when", async () => {
  const view = await render(<Overview screen={cockpit({ month: "2027-01", found_at: "2026-12-28T09:00:00+00:00", checked_at: "2026-12-28T09:00:00+00:00" })} />);
  expect(screen.getByText("TransUnion guide in use")).toBeTruthy();
  expect(screen.getByText("January 2027")).toBeTruthy();
  expect(screen.getByText("First used 28 Dec 2026 · last looked for a newer guide 28 Dec 2026")).toBeTruthy();
  await view.rerender(<Overview screen={cockpit({ month: "2026-12", found_at: null, checked_at: null })} />);
  expect(screen.getByText("This month's guide")).toBeTruthy();
  await view.rerender(<Overview screen={cockpit(null)} />); // an older server
  expect(screen.queryByTestId("overview-tu-guide")).toBeNull();
});
