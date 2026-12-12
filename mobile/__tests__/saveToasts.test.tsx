/**
 * #725 (owner, 9 Dec 2026: "a toast on every save and result"): saves that confirmed nothing now say so. Deleting a draft
 * said nothing when it worked and, on a failure, swallowed the error; both are now a toast.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<any>();
const mockSuccess = jest.fn();
const mockError = jest.fn();
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockSuccess(...a), error: (...a: unknown[]) => mockError(...a) } }));

const { SubmissionsWebHeader } = require("@/src/features/submissions/sections/SubmissionsWebHeader");

/** A view with every style empty and the dealer's two drafts open. */
function view(over: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    isAdmin: false, items: [], router: { push: jest.fn() }, loading: false, bucket: "incoming", counts: {}, setBucket: jest.fn(),
    baseItems: [], dealFilter: "all", dealCounts: {}, setDealFilter: jest.fn(), colors: { onPrimary: "#fff", textSecondary: "#999", danger: "#f00" },
    drafts: [{ id: "d1", label: "2021 Polo", updated_at: "2026-12-09T08:00:00Z" }, { id: "d2", label: "2019 Golf", updated_at: "2026-12-09T08:05:00Z" }],
    draftsExpanded: true, setDraftsExpanded: jest.fn(), setDrafts: jest.fn(), ...over,
  };
  return new Proxy(base, { get: (t, k: string) => (k === "styles" ? new Proxy({}, { get: () => ({}) }) : t[k]) });
}

describe("deleting a draft", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("says it is deleted, once, and removes it from the list", async () => {
    mockApi.mockResolvedValue({});
    const v = view();
    await render(<SubmissionsWebHeader view={v} />);
    await fireEvent.press(screen.getByTestId("delete-draft-d1"));
    await waitFor(() => expect(mockSuccess).toHaveBeenCalledTimes(1));
    expect(mockSuccess).toHaveBeenCalledWith("Draft deleted");
    expect(mockApi).toHaveBeenCalledWith("/api/drafts/d1", { method: "DELETE" });
    expect((v as any).setDrafts).toHaveBeenCalledTimes(1);
    expect(mockError).not.toHaveBeenCalled();
  });

  test("says when it could not be deleted, and keeps the draft", async () => {
    const failure = new Error("The server did not answer.");
    mockApi.mockRejectedValue(failure);
    const v = view();
    await render(<SubmissionsWebHeader view={v} />);
    await fireEvent.press(screen.getByTestId("delete-draft-d2"));
    await waitFor(() => expect(mockError).toHaveBeenCalledTimes(1));
    expect(mockError).toHaveBeenCalledWith("Couldn't delete the draft", failure);
    expect((v as any).setDrafts).not.toHaveBeenCalled();
    expect(mockSuccess).not.toHaveBeenCalled();
  });
});
