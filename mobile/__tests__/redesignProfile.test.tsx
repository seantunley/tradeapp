/** Dealer portal redesign (#211): what the Profile (#3a) cards show. */
import { describe, expect, it } from "@jest/globals";
import type { User } from "@/src/context/AuthContext";
import { cards, initials, passkeyLine, roleLine } from "@/src/redesign/profile/model";

const user = {
  id: "u", email: "dave@example.com", role: "dealer", is_manager: true, is_cover_agent: true,
  dealer_info: { first_name: "Dave", last_name: "Naidoo", phone: "082 555 0142", job_title: "" },
  dealership: { id: "d", name: "Northcliff Motors", address: "14 Beyers Naudé Dr, Northcliff", province: "Gauteng" },
} as User;

describe("redesign profile", () => {
  it("names the person and their rights", () => {
    expect(initials(user)).toBe("DN");
    expect(roleLine(user)).toBe("Manager · gives cover");
    expect(roleLine({ ...user, is_manager: false, is_cover_agent: false })).toBe("Dealer");
    expect(roleLine({ ...user, is_manager: undefined, is_cover_agent: undefined, is_pricing_agent: true })).toBe("Manager · gives cover");
  });

  it("shows Not set for empty fields and prefers the loaded dealership", () => {
    const c = cards(user, { name: "Northcliff Motors (Pty) Ltd", vat_no: "4120 238 776", bank_account_no: "•••• 4471" });
    expect(c.contact.find((r) => r.k === "Job title")?.v).toBe("Not set");
    expect(c.invoice.map((r) => r.v)).toEqual(["Northcliff Motors (Pty) Ltd", "4120 238 776", "Not set", "Not set"]);
    expect(c.address[0]).toEqual({ k: "Address", v: "14 Beyers Naudé Dr, Northcliff", wide: true });
    expect(c.banking.find((r) => r.k === "Account no.")?.v).toBe("•••• 4471");
  });

  it("counts passkeys", () => {
    expect([0, 1, 3].map(passkeyLine)).toEqual(["No passkeys yet", "1 passkey", "3 passkeys"]);
  });
});
