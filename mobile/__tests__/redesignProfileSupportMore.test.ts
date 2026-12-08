/** Profile, Support and More in the Car Feed look (#485): the FAQ's cover rule, the More list and the Contact section. */
import { describe, expect, it } from "@jest/globals";

import type { User } from "@/src/context/AuthContext";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { cards } from "@/src/redesign/profile/model";
import { FAQ, matchesFaq } from "@/src/redesign/support/content";

describe("Support FAQ", () => {
  it("has the prototype's five questions, and covers have no timer (#454)", () => {
    expect(FAQ).toHaveLength(5);
    const [, answer] = FAQ.find(([q]) => q === "How long do covers stay open?")!;
    expect(answer).toMatch(/live feed for 14 days/);
    expect(answer).toMatch(/until you record the outcome/);
    expect(FAQ.map(([, a]) => a).join(" ")).not.toMatch(/\b(expire|expires|cost|fees?)\b/i);
  });
  it("searches questions and answers", () => {
    expect(FAQ.filter((f) => matchesFaq("whatsapp", f)).map(([q]) => q)).toEqual(["Can I contact the dealer who covered my car?"]);
    expect(FAQ.filter((f) => matchesFaq("  ", f))).toHaveLength(5);
  });
});

describe("More", () => {
  it("lists the prototype's rows in its order (plus Recon suppliers, #627), Rewards only while it is on", () => {
    expect(shownWith(MORE_LIST, { rewards: false }).map((i) => i.label)).toEqual(
      ["Get cover", "VIN reports", "Profile", "Recon suppliers", "Support & FAQs", "Privacy policy", "Why TradeAPP"]);
    expect(shownWith(MORE_LIST, { rewards: true }).map((i) => i.to)).toContain("/rewards");
  });
});

describe("Profile Contact", () => {
  it("shows the first name and surname first", () => {
    const u = { id: "u", email: "d@x.co.za", role: "dealer", dealer_info: { first_name: "Dave", last_name: "" } } as User;
    expect(cards(u, null).contact.slice(0, 2)).toEqual([{ k: "First name", v: "Dave" }, { k: "Surname", v: "Not set" }]);
  });
});
