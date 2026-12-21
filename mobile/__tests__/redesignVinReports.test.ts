/** Car Feed VIN reports (#482): the list's search and status tags, and every order gap shown under its own field. */
import { describe, expect, it } from "@jest/globals";

import { GAP_FIELD, matching, missing, statusOf, type Order } from "@/src/redesign/vin/model";

const ORDERS: Order[] = [
  { id: "1", make: "Toyota", vin: "AHTKB3CD702614573", report_label: "Accident & Claim History", status: "completed" },
  { id: "2", make: "BMW", vin: "WBA7X1105N9K40817", report_label: "Ownership report", status: "pending" },
  { id: "3", make: "Mercedes-Benz", vin: "WDD2050422F591204", report_type: "oem_spec", status: "failed" },
];

describe("VIN reports search", () => {
  it("matches the car, part of the VIN or the report, in any case", () => {
    expect(matching(ORDERS, "").map((o) => o.id)).toEqual(["1", "2", "3"]);
    expect(matching(ORDERS, "  toy ").map((o) => o.id)).toEqual(["1"]);
    expect(matching(ORDERS, "9k408").map((o) => o.id)).toEqual(["2"]);
    expect(matching(ORDERS, "ownership").map((o) => o.id)).toEqual(["2"]);
    expect(matching(ORDERS, "oem_spec").map((o) => o.id)).toEqual(["3"]); // no label: the report type
    expect(matching(ORDERS, "audi")).toEqual([]);
  });
});

describe("VIN reports status tags", () => {
  it("distinguishes a scheduled order from an available report awaiting ownership", () => {
    const order = { id: "b", ownership_stage: "scheduled" as const };
    expect(statusOf({ ...order, status: "pending" }).label).toBe("Scheduled");
    expect(statusOf({ ...order, status: "completed" }).label).toBe("Ready");
  });
  it("Ready in green, Processing dim, a failure in red", () => {
    expect(statusOf({ id: "a", status: "completed" })).toEqual({ label: "Ready", tone: "green" });
    expect(statusOf({ id: "a", status: "pending" })).toEqual({ label: "Processing", tone: "dim" });
    expect(statusOf({ id: "a" })).toEqual({ label: "Processing", tone: "dim" });
    expect(statusOf({ id: "a", status: "failed" })).toEqual({ label: "Failed", tone: "red" });
    expect(statusOf({ id: "a", status: "expired" })).toEqual({ label: "Expired", tone: "red" });
  });
});

describe("VIN reports order gaps", () => {
  const reports = [{ id: "vin_history", label: "Accident & Claim History", blurb: "" }, { id: "kredo_cartrust", label: "Ownership", blurb: "" }];
  const ok = { vin: "AHTKB3CD702614573", make: "Toyota", pick: "vin_history", plate: "", km: "", reports };
  it("each gap names the field it is shown under", () => {
    const gaps = [
      missing({ ...ok, vin: "" }),
      missing({ ...ok, make: "" }),
      missing({ ...ok, pick: null }),
      missing({ ...ok, pick: "kredo_cartrust" }),
      missing({ ...ok, pick: "kredo_cartrust", plate: "ML37YVGP" }),
    ];
    expect(gaps.map((g) => GAP_FIELD[g![0]])).toEqual(["vin", "make", "report", "plate", "km"]);
  });
});
