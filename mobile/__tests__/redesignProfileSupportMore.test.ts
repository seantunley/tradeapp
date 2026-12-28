/** Profile, Support and More in the Car Feed look (#485): the FAQ's cover rule, the More list and the Contact section. */
import { describe, expect, it } from "@jest/globals";

import type { User } from "@/src/context/AuthContext";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { cards } from "@/src/redesign/profile/model";
import { FAQ, GUIDES, matchesFaq, matchesGuide } from "@/src/redesign/support/content";
import { DSTEPS } from "@/src/redesign/submit/model";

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
  it("sends a dealer to Settings for Reports on a computer", () => {
    expect(FAQ.find(([, q]) => q === "Where do I find Reports?")?.[2]).toBe("On a computer, open Settings in the menu, then Reports. On a phone, open More, then Reports.");
  });
  it("covers the features added since 14 December (#1278)", () => {
    expect(GUIDES.filter((g) => matchesGuide("outside tradeapp review sale", g)).map((g) => g.title)).toEqual(["Record a sale outside TradeApp"]);
    expect(GUIDES.filter((g) => matchesGuide("archive restore", g)).map((g) => g.title)).toEqual(["Keep your external dealers"]);
    expect(FAQ.filter((f) => matchesFaq("customer sold elsewhere", f)).map(([, q]) => q)).toEqual(["What if the customer sold the vehicle elsewhere?"]);
    expect(GUIDES.filter((g) => matchesGuide("copy link 24 hours", g)).map((g) => g.title)).toEqual(["Share a vehicle with another dealer"]);
    expect(FAQ.filter((f) => matchesFaq("my picks", f)).map(([, q]) => q)).toEqual(["How does Give cover order the vehicles?"]);
    expect(FAQ.filter((f) => matchesFaq("notifications push email", f)).map(([, q]) => q)).toEqual(["How do I choose my notifications?"]);
    // The No deal choice moved to Deal done: Help must not offer it there.
    expect(JSON.stringify(FAQ)).not.toMatch(/Kept it for stock|Sold to a dealer elsewhere/);
  });
  it("covers December's later changes, in the wizard's own step order (#1497)", () => {
    const steps = GUIDES.find((g) => g.title === "Get cover on a vehicle")!.steps.join(" ");
    const places = DSTEPS.map((name) => steps.indexOf(name));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    const guide = (q: string) => GUIDES.filter((g) => matchesGuide(q, g)).map((g) => g.title);
    const faq = (q: string) => FAQ.filter((f) => matchesFaq(q, f)).map(([, question]) => question);
    expect(guide("ava recording")).toEqual(["Inspect a vehicle by voice with Ava"]);
    expect(guide("reopen ticket")).toEqual(["Send a support ticket"]);
    expect(faq("certificate")).toEqual(["What is a Cover Certificate?"]);
    expect(faq("passkey")).toEqual(["Can I sign in with Face ID or a fingerprint?"]);
    expect(faq("mfa reset")).toEqual(["I still can't sign in. Who can help?"]);
    expect(faq("subject to view")).toEqual(["What if I haven't inspected the vehicle?"]);
    // Home's dashboard and its worklist count different things under similar names (#1498 review).
    expect(faq("new to cover today")).toEqual(["What do the numbers on Home mean?"]);
    expect(faq("numbers on home")[0]).toBe("What do the numbers on Home mean?");
    expect(FAQ.find(([, q]) => q === "What do the numbers on Home mean?")![2]).toMatch(/added today.*last 30 days.*Worklist.*received today/);
    expect(FAQ.find(([, q]) => q === "Does my phone stay awake while Ava listens?")![2]).toMatch(/asks your phone.*Battery saver.*start again/);
    expect(faq("live listings")).toEqual(["Which adverts do Live listings show?"]);
  });
  it("covers the changes of 25 December (#1567)", () => {
    const guide = (q: string) => GUIDES.filter((g) => matchesGuide(q, g)).map((g) => g.title);
    const faq = (q: string) => FAQ.filter((f) => matchesFaq(q, f)).map(([, question]) => question);
    expect(guide("skip add details")).toEqual(["Add condition and recon after the deal"]);
    expect(faq("isizulu")).toEqual(["Which languages can I speak to Ava?"]);
    expect(faq("province")).toEqual(["Which province does my vehicle show?"]);
    expect(faq("lost signal")).toEqual(["I lost signal while sending a vehicle. Was it sent?"]);
    expect(faq("collapse menu")).toEqual(["Can I make the menu smaller?"]);
    expect(faq("12 hours")).toEqual(["How long do I stay signed in?"]);
    expect(faq("closes by itself 30 days")).toContain("What if I never record an outcome?");
    // The Trading desk is on a computer only (owner, 25 December 2026): nothing sends a phone there.
    const desk = GUIDES.find((g) => g.icon === "tradingDesk")!;
    expect([desk.summary, ...desk.steps].join(" ")).not.toMatch(/More on a phone/);
    expect(desk.steps[0]).toMatch(/On a computer.*isn't on the phone/);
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
      ["Get cover", "Reports", "Profile", "Recon suppliers", "Support & FAQs"]);
    expect(shownWith(MORE_LIST, { rewards: true }).map((i) => i.to)).toContain("/rewards");
  });
});

describe("Profile Contact", () => {
  it("shows the first name and surname first", () => {
    const u = { id: "u", email: "d@x.co.za", role: "dealer", dealer_info: { first_name: "Dave", last_name: "" } } as User;
    expect(cards(u, null).contact.slice(0, 2)).toEqual([{ k: "First name", v: "Dave" }, { k: "Surname", v: "Not set" }]);
  });
});
