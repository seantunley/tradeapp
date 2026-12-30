import React from "react";
import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AdminAvaScreen from "@/src/features/admin-ava/AdminAvaScreen";
import { apiFetch } from "@/src/api";
import { crossChecks } from "@/src/features/ava/checks";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => () => null);

it("cross-checks only evidence in the current form without changing it", () => {
  const form: Parameters<typeof crossChecks>[0] = {
    mileage: "65000", lastServiceMileage: "70000", serviceHistory: "Partial Service History",
    paintEvidence: false, accidentDamage: true, accidentTypes: ["Structural"], overallCondition: "Excellent",
    unseen: false, reconItems: [], markedPanels: [
      { panel: "bonnet", state: "Dents", additional_states: ["Resprayed"], microns: null },
      { panel: "left_front_tyre", state: "Needs replacing", microns: null },
    ],
  };
  const original = JSON.stringify(form);
  expect(crossChecks(form, false).map(check => check.step)).toEqual([3]);
  expect(crossChecks(form, true).map(check => check.step)).toEqual([3, 4, 5, 5, 5]);
  expect(JSON.stringify(form)).toBe(original);
  expect(crossChecks({ ...form, unseen: true }, true)).toHaveLength(0);
  expect(crossChecks({ ...form, mileage: "75000", paintEvidence: true, overallCondition: "Good",
    reconItems: [{ category: "Tyres", amount: "1200", photos: [] }] }, true)).toHaveLength(0);
});

it("separates live slots from period usage and requires a reason before a switch is stored", async () => {
  const day = { guided: 2, notes: 1, seconds: 180, metered: 3, closed: 3, indexed: 2, recordings: 3, requests: 2,
    priced: 1, learned: 1, busy: 0, duplicates: 0, failed: 0, unknown: 0, usd_micro: 150000, video_seconds: 0 };
  const features = { cross_checks: true, live_video: true, recon_voice: true, learning: true, recording_intelligence: true };
  const request = jest.mocked(apiFetch);
  request.mockResolvedValueOnce({ capacity: { active: 6, total: 16, per_site: 4, seconds: 900 }, operator: true, revision: 2, features,
    days: [{ ...day, day: "2026-12-30" }, { ...day, day: "2026-12-29" }] });
  await render(<AdminAvaScreen />);
  expect(await screen.findByText("6 of 16 slots in use")).toBeTruthy();
  expect(screen.getByText("$0.30")).toBeTruthy();
  await fireEvent.press(screen.getByText("Today"));
  expect(screen.getByText("$0.15")).toBeTruthy();
  await fireEvent(screen.getByTestId("ava-toggle-live_video"), "valueChange", false);
  expect(request).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText("Reason for change"), "Pause sharing");
  request.mockResolvedValueOnce({ features: { ...features, live_video: false }, revision: 3 });
  await fireEvent.press(screen.getByTestId("ava-confirm"));
  await waitFor(() => expect(screen.getByText("Off")).toBeTruthy());
  expect(request).toHaveBeenLastCalledWith("/api/admin/ava", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ feature: "live_video", enabled: false, reason: "Pause sharing", revision: 2 }),
  }));
});
