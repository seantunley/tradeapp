/** Profile, Support and More in the Car Feed look (#485): the FAQ's cover rule, the More list and the Contact section. */
import { describe, expect, it } from "@jest/globals";

import type { User } from "@/src/context/AuthContext";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { cards } from "@/src/redesign/profile/model";
import { FAQ, GUIDES, matchesFaq, matchesGuide } from "@/src/redesign/support/content";

describe("Support FAQ", () => {
  it("explains the feed and cover rule (#454)", () => {
    const [, , answer] = FAQ.find(([, q]) => q === "How long do covers stay open?")!;
    expect(answer).toMatch(/open for covers for 14 days, or the number of days you choose/);
    expect(answer).toMatch(/until you record the outcome/);
    expect(answer).not.toMatch(/\b(expire|expires|cost|fees?)\b/i);
  });
  it("searches topics, questions and answers", () => {
    expect(FAQ.filter((f) => matchesFaq("call whatsapp", f)).map(([, q]) => q)).toEqual(["Can I contact the dealer who covered my car?"]);
    expect(FAQ.filter((f) => matchesFaq("reports estimates", f)).map(([, q]) => q)).toEqual(["Why are trade and retail values labelled as estimates?"]);
    expect(FAQ.filter((f) => matchesFaq("  ", f))).toHaveLength(FAQ.length);
    expect(GUIDES.filter((g) => matchesGuide("dealer file", g)).map((g) => g.title)).toEqual(["Share a Trust Report"]);
  });
  it("covers the features added since 14 December (#1278)", () => {
    expect(GUIDES.filter((g) => matchesGuide("outside tradeapp review sale", g)).map((g) => g.title)).toEqual(["Record a sale outside TradeAPP"]);
    expect(GUIDES.filter((g) => matchesGuide("archive restore", g)).map((g) => g.title)).toEqual(["Keep your external dealers"]);
    expect(FAQ.filter((f) => matchesFaq("customer sold elsewhere", f)).map(([, q]) => q)).toEqual(["What if the customer sold the vehicle elsewhere?"]);
    expect(GUIDES.filter((g) => matchesGuide("copy link 24 hours", g)).map((g) => g.title)).toEqual(["Share a vehicle with another dealer"]);
    expect(FAQ.filter((f) => matchesFaq("my picks", f)).map(([, q]) => q)).toEqual(["How does Give cover order the vehicles?"]);
    expect(FAQ.filter((f) => matchesFaq("notifications push email", f)).map(([, q]) => q)).toEqual(["How do I choose my notifications?"]);
    // The No Deal Done choice moved to Deal Done: Help must not offer it there.
    expect(JSON.stringify(FAQ)).not.toMatch(/Kept it for stock|Sold to a dealer elsewhere/);
  });
  it("keeps help wording dealer-safe (#823)", () => {
    const text = [...FAQ.flat(), ...GUIDES.flatMap((g) => [g.title, g.summary, ...g.steps])].join(" ");
    expect(text).not.toMatch(/\b(AI|ChatGPT|OpenAI|Gemini|prompt|generated|OutVIN|Kredo|CarTrust|Bimmervin|mbtools|TU|fees?|prices? per|Rewards)\b/);
    expect(text).not.toMatch(/Alerts from the desktop sidebar|Contact next to the cover/);
  });
});

describe("More", () => {
  it("keeps support in More without marketing or policy pages and respects the Rewards flag", () => {
    expect(shownWith(MORE_LIST, { rewards: false }).map((i) => i.label)).toEqual(
      ["Get cover", "VIN reports", "Profile", "Recon suppliers", "Support & FAQs"]);
    expect(shownWith(MORE_LIST, { rewards: true }).map((i) => i.to)).toContain("/rewards");
  });
});

describe("Profile Contact", () => {
  it("shows the first name and surname first", () => {
    const u = { id: "u", email: "d@x.co.za", role: "dealer", dealer_info: { first_name: "Dave", last_name: "" } } as User;
    expect(cards(u, null).contact.slice(0, 2)).toEqual([{ k: "First name", v: "Dave" }, { k: "Surname", v: "Not set" }]);
  });
});
