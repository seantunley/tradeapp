/** #724, #727: the applicant's one-time links carry their secret in the URL fragment; the cockpit shows each
 * application's state. */
import { test, expect, jest } from "@jest/globals";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/utils/storage", () => ({ storage: {} }));
jest.mock("@/src/utils/reportError", () => ({ reportError: jest.fn() }));

const secret = "a1".repeat(32);

test("a link's secret is read only from its own fragment name and only in the expected shape", () => {
  const { grantFromHash } = require("@/src/redesign/onboarding/draft");
  expect(grantFromHash("#purchase=" + secret, "purchase")).toBe(secret);
  expect(grantFromHash("#purchase=" + secret, "resume")).toBe("");
  expect(grantFromHash("#resume=" + secret, "resume")).toBe(secret);
  expect(grantFromHash("#token=" + secret, "token")).toBe(secret);
  expect(grantFromHash("#x=1&token=" + secret, "token")).toBe(secret);
  expect(grantFromHash("#token=" + secret, "resume")).toBe("");
  expect(grantFromHash("#resume=" + secret.toUpperCase(), "resume")).toBe("");
  expect(grantFromHash("#resume=" + secret + "00", "resume")).toBe("");
  expect(grantFromHash("", "resume")).toBe("");
});

test("addresses compare as the server compares them", () => {
  const { sameEmail } = require("@/src/redesign/onboarding/draft");
  expect(sameEmail("Dealer@Example.com ", "dealer@example.com")).toBe(true);
  expect(sameEmail("", "")).toBe(false);
  expect(sameEmail("a@example.com", "b@example.com")).toBe(false);
});
