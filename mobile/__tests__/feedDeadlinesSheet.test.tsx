/** Cover deadlines, History (#1499): a cover cancelled because the vehicle changed says so, as Covers given does. */
import { expect, it, jest } from "@jest/globals";
import { render, screen, within } from "@testing-library/react-native";
import React from "react";

const cover = (id: string, status: string) => ({ id: "car-" + id, make_name: "VW", model_name: "Polo", reference: "TA-" + id,
  created_at: "2026-12-10T08:00:00Z", open_until: "2026-12-24T08:00:00Z", group: "history",
  my_cover: { id, price_zar: 200000, status, created_at: "2026-12-11T08:00:00Z" } });
const mockCars = [cover("1", "cancelled"), cover("2", "closed"), cover("3", "declined")];
const mockNone = { count: 0, value: 0 };
const mockPage = { submissions: mockCars, total: 3, next_offset: null, changes_at: null, facets: { all: 3, standing: 0, history: 3 },
  figures: { standing: mockNone, soon: mockNone, off: mockNone, accepted: mockNone }, groups: { soon: 0, later: 0, off: 0, unknown: 0, history: 3 } };
jest.mock("@/src/redesign/submissions/useListWindow", () => ({ useListWindow: () => ({ q: "", setQ: () => {}, data: mockPage, last: mockPage,
  error: null, reload: () => {}, more: () => {} }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));

const { FeedDeadlinesSheet } = require("@/src/redesign/give/FeedDeadlinesSheet");

it("tells a cancelled cover from one closed by a sale", async () => {
  await render(<FeedDeadlinesSheet open onClose={() => {}} now={Date.parse("2026-12-15T08:00:00Z")} />);
  const row = (id: string) => within(screen.getByTestId("feed-deadline-row-car-" + id));
  expect(row("1").getByText("Cancelled")).toBeTruthy();
  expect(row("1").getByText("Vehicle changed")).toBeTruthy();
  expect(row("1").queryByText("Closed")).toBeNull();
  expect(row("2").getByText("Closed")).toBeTruthy();
  expect(row("3").getByText("Declined")).toBeTruthy();
});
