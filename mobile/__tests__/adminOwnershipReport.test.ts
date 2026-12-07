/** #468: the admin cockpit shows a car's ownership report state, and offers it to open once completed. */
import { describe, expect, it } from "@jest/globals";

import { ownershipState } from "@/src/features/admin-dashboard/sections/SubmissionOwnershipReport";

describe("admin ownership report state", () => {
  it("names each state, and only a completed report can be opened", () => {
    expect(ownershipState(null)).toEqual({ label: "Not ordered", tone: "neutral", ready: false });
    expect(ownershipState({ status: "pending" })).toMatchObject({ label: "Ordered, waiting for the report", ready: false });
    expect(ownershipState({ status: "ordering" }).ready).toBe(false);
    expect(ownershipState({ status: "failed" })).toMatchObject({ label: "Failed", tone: "danger", ready: false });
    expect(ownershipState({ status: "completed" })).toEqual({ label: "Completed", tone: "ok", ready: true });
  });
});
