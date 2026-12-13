import { test, expect } from "@jest/globals";
import { emptyForm, firstInvalidStep, submission, validate, requiredProgress, formatCipc, mobileForDisplay, mobileForDraft } from "@/src/redesign/onboarding/model";

const complete = { ...emptyForm, first_name: "Sam", surname: "Dealer", email: "sam@example.com", mobile: "0821234567",
  dealership: "Test Motors", registered_name: "Test Motors Pty Ltd", role: "Dealer principal", entity_type: "company",
  company_reg_no: "2020/123456/07", vat_registered: "no", address: "1 Test Road, Cape Town", province: "Western Cape",
  regions: ["Western Cape"], notifications: "email", privacy_acknowledged: true, application_declaration: true };
test("blank application cannot proceed", () => expect(firstInvalidStep(validate(emptyForm))).toBe(0));
test("complete non-VAT application does not need tax or marketing consent", () => expect(validate(complete)).toEqual({}));
test("conditional requirements and normalization", () => {
  expect(validate({ ...complete, vat_registered: "yes" }).vat_no).toBeTruthy();
  expect(validate({ ...complete, same_registered_address: false }).registered_address).toBeTruthy();
  expect(validate({ ...complete, additional_sites: [""] }).additional_sites).toBeTruthy();
  expect(submission({ ...complete, vat_no: "4999999999" }, "a".repeat(64), 2).onboarding.vat_no).toBe("");
  expect(submission(complete, "a".repeat(64), 2).onboarding.registered_address).toBe(complete.address);
});

test("progress measures required valid fields, including conditional fields", () => {
  expect(requiredProgress(emptyForm)).toBe(0);
  expect(requiredProgress(complete)).toBe(100);
  expect(requiredProgress({ ...complete, vat_registered: "yes" })).toBeLessThan(100);
  expect(requiredProgress({ ...complete, same_registered_address: false })).toBeLessThan(100);
});
test("CIPC formatting preserves invalid input for validation", () => {
  expect(formatCipc("202012345607")).toBe("2020/123456/07");
  expect(formatCipc("2020/123456/07")).toBe("2020/123456/07");
  expect(formatCipc("invalid")).toBe("invalid");
});

test("the South African phone prefix survives local input, paste and draft resume", () => {
  for (const value of ["82 123 4567", "0821234567", "27821234567", "+27821234567"]) {
    expect(mobileForDraft(value)).toBe("+27821234567");
    expect(mobileForDisplay(mobileForDraft(value))).toBe("821234567");
  }
  expect(mobileForDraft("+441234567890")).toBe("+441234567890");
  expect(mobileForDraft("")).toBe("");
  expect(validate({ ...complete, mobile: mobileForDraft("82 123") }).mobile).toBeTruthy();
});

test("blank dropdowns require explicit selection including the first option", () => {
  const errors = validate({ ...complete, role: "", province: "" });
  expect(errors.role).toBeTruthy();
  expect(errors.province).toBeTruthy();
  expect(validate({ ...complete, role: "Dealer principal", province: "Eastern Cape" })).toEqual({});
});
