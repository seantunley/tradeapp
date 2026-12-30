/** #1601: a factory options report already ordered stays on the car's page when its make is no longer offered. */
import { expect, test } from "@jest/globals";
import { availableReportTypes } from "@/src/components/vehicle/VinLinkedReportsCard";

const none = { isBimmerSupported: false, isMbSupported: false, isOutvinSupported: false, isLandroverSupported: false,
  isPorscheSupported: false, isFerrariSupported: false };

test("factory options shows for an offered make, or when the car already has the report", () => {
  const vin = "WVWZZZ1KZAM123456";
  expect(availableReportTypes({ vin }, none)).not.toContain("outvin_spec");
  expect(availableReportTypes({ vin }, { ...none, isOutvinSupported: true })).toContain("outvin_spec");
  const report_orders = [{ type: "outvin_spec", status: "delivered" }] as any;
  expect(availableReportTypes({ vin, report_orders }, none)).toContain("outvin_spec");
});
