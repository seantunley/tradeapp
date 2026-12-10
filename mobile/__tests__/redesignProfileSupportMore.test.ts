/** Profile, Support and More in the Car Feed look (#485): the FAQ's cover rule, the More list and the Contact section. */
import { describe, expect, it } from "@jest/globals";

import type { User } from "@/src/context/AuthContext";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { cards } from "@/src/redesign/profile/model";
import { FAQ, matchesFaq } from "@/src/redesign/support/content";

describe("Support FAQ", () => {
  it("explains the feed and cover rule (#454)", () => {
    const [, , answer] = FAQ.find(([, q]) => q === "How long do covers stay open?")!;
    expect(answer).toMatch(/live feed for 14 days/);
    expect(answer).toMatch(/until you record the outcome/);
    expect(answer).not.toMatch(/\b(expire|expires|cost|fees?)\b/i);
  });
  it("searches topics, questions and answers", () => {
    expect(FAQ.filter((f) => matchesFaq("whatsapp", f)).map(([, q]) => q)).toEqual(["Can I contact the dealer who covered my car?"]);
    expect(FAQ.filter((f) => matchesFaq("reports estimates", f)).map(([, q]) => q)).toEqual(["Why are trade and retail values labelled as estimates?"]);
    expect(FAQ.filter((f) => matchesFaq("  ", f))).toHaveLength(FAQ.length);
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
