/**
 * Trade-flow redesign, step 8d (Profile 3a): the four detail cards read the user and their dealership's invoice
 * details, show "Not set" for gaps, and mask the bank account.
 */
import { describe, expect, test } from "@jest/globals";
import { NOT_SET, masked, profileCards } from "@/src/features/profile/profileCards";

const user = { email: "dave@nm.co.za", role: "dealer", is_cover_agent: true, dealer_info: { phone: "082 555 0142", job_title: "Used car manager" }, company_info: { company_name: "Northcliff Motors" } };

describe("profile cards", () => {
  test("contact and role", () => {
    const contact = profileCards(user, null)[0];
    expect(contact.rows).toEqual([
      { k: "Email", v: "dave@nm.co.za" }, { k: "Phone", v: "082 555 0142" },
      { k: "Job title", v: "Used car manager" }, { k: "Role", v: "Dealer · gives cover" },
    ]);
    expect(contact.editable).toBe(false);
  });

  test("dealership details first, the user's company as a fallback, gaps say Not set", () => {
    const [, company, address, banking] = profileCards(user, { name: "Northcliff Motors (Pty) Ltd", vat_no: "4120238776", bank_name: "FNB", bank_account_no: "6200 1234 4471" });
    expect(company.rows[0].v).toBe("Northcliff Motors (Pty) Ltd");
    expect(company.rows[2].v).toBe(NOT_SET);
    expect(address.rows[0].v).toBe(NOT_SET);
    expect(banking.rows.find((r) => r.k === "Account no.")?.v).toBe("••••4471");
    expect(profileCards(user, null)[1].rows[0].v).toBe("Northcliff Motors");
  });

  test("masked account numbers", () => {
    expect(masked(null)).toBe(NOT_SET);
    expect(masked(" ")).toBe(NOT_SET);
    expect(masked("123")).toBe("••••123");
  });
});
