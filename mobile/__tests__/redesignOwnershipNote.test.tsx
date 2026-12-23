/** #527 (PR #528 review): the new-look My car says what a completed ownership report holds, in both layouts (the
 *  report rows feed ReportsTab on desktop and mobile), the same as the classic card's chips. */
import { describe, expect, it } from "@jest/globals";
import { render } from "@testing-library/react-native";
import React from "react";

import { ownershipNote } from "@/src/redesign/vehicle/model";
import { ReportsTab } from "@/src/redesign/vehicle/Tabs";

const done = (ownership_status: string, extra: object = {}) => ({ status: "completed", ownership_status, ...extra });

describe("the ownership report's row", () => {
  it("names each outcome, and keeps the usual description otherwise", () => {
    expect(ownershipNote(done("not_included"))).toBe("Ownership history not included in this report");
    expect(ownershipNote(done("no_record"))).toBe("No ownership record returned");
    expect(ownershipNote(done("pending"))).toBe("Awaiting ownership information");
    expect(ownershipNote(done("unknown"))).toBe("Ownership details couldn't be read: open the report");
    expect(ownershipNote(done("populated", { ownership_summary: { count: 9 } }))).toBe("9 owners on record");
    expect(ownershipNote(done("populated", { ownership_summary: { count: 1 } }))).toBe("1 owner on record");
    // A partly read report: the count is a minimum (#473; PR #528 re-review).
    expect(ownershipNote(done("populated", { ownership_summary: { count: 50, complete: false } }))).toBe("At least 50 owners on record");
    expect(ownershipNote(done("populated", { ownership_summary: { count: 9, complete: true } }))).toBe("9 owners on record");
    expect(ownershipNote(done("populated"))).toBeNull();
    expect(ownershipNote({ status: "pending", ownership_status: "not_included" })).toBeNull(); // not delivered yet
    expect(ownershipNote(null)).toBeNull();
    // An order the supplier never answered is told as it is; one that failed says what to do (#1499).
    expect(ownershipNote({ status: "ordering", ownership_unconfirmed: true })).toMatch(/isn't confirmed yet.*don't need to order it again/);
    expect(ownershipNote({ status: "pending", can_reorder: true })).toMatch(/never arrived. You can order it again/);
    expect(ownershipNote({ status: "failed" })).toMatch(/couldn't be completed. You can order it again/);
  });

  it("shows the outcome on the rendered row", async () => {
    const row = (ct: any) => ({ key: "kredo_cartrust", badge: "OWN", title: "Ownership report", cta: "Open",
      sub: ownershipNote(ct) ?? "Ownership, finance and microdot" });
    const notIncluded = await render(<ReportsTab rows={[row(done("not_included"))]} />);
    expect(notIncluded.getByText("Ownership history not included in this report")).toBeTruthy();
    expect(notIncluded.queryByText("Ownership, finance and microdot")).toBeNull();
    notIncluded.unmount();
    const noRecord = await render(<ReportsTab rows={[row(done("no_record"))]} />);
    expect(noRecord.getByText("No ownership record returned")).toBeTruthy();
    expect(noRecord.queryByText("Ownership, finance and microdot")).toBeNull();
  });
});
