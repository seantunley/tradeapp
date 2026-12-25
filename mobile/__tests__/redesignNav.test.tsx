/** Dealer portal redesign (#211): which menu item and phone tab each page lights up. */
import { describe, expect, it } from "@jest/globals";
import { dealerTools, activeKey, activeTab, hidesTabBar, MENU, MORE_LIST, shownWith, TABS } from "@/src/redesign/nav";

describe("redesign navigation", () => {
  it("has the design's desktop menu and five phone tabs, in order", () => {
    expect(MENU.map((i) => i.label)).toEqual(["Home", "Trading desk", "Get cover", "Give cover", "My Valuations", "My Covers", "Valuation History", "Reports",
      "Recon suppliers", "External dealers", "Rewards"]);
    expect(TABS.map((i) => i.label)).toEqual(["Home", "Get cover", "Give cover", "Valuations", "More"]);
  });

  it("hides tabs for focused capture and detail pages, but keeps them for the queues", () => {
    for (const path of ["/(app)/submit", "/scan", "/cover/id", "/covers/id", "/vehicle/id"]) expect(hidesTabBar(path)).toBe(true);
    for (const path of ["/get-cover", "/saved-drafts", "/cover", "/submissions", "/history"]) expect(hidesTabBar(path)).toBe(false);
  });

  it("adds the private directory for a dealer manager only, without changing the shared menu", () => {
    const link = "/external-dealers";
    const links = (role: string, is_manager: boolean) => dealerTools(MORE_LIST, { role, is_manager }).map(i => i.to);
    expect(links("dealer", true)).toContain(link);
    expect(links("dealer", false)).not.toContain(link);
    expect(links("admin", true)).not.toContain(link);
    expect(MORE_LIST.map(i => i.to)).not.toContain(link);
  });

  it("marks the section a page belongs to", () => {
    expect(activeKey("/")).toBe("home");
    expect(activeKey("/(app)")).toBe("home");
    expect(activeKey("/scan")).toBe("getCover");
    expect(activeKey("/cover/abc")).toBe("giveCover");
    expect(activeKey("/vehicle/abc")).toBe("submissions");
    expect(activeKey("/vin-reports/new")).toBe("vinReports");
    expect(activeKey("/support")).toBe("");
    expect(activeKey("/coverage")).toBe("");
    expect(activeKey("/covers/abc")).toBe("submissions"); // your own car's covers (#1536)
    expect(activeKey("/my-covers")).toBe("myCovers");
    expect(activeKey("/suppliers")).toBe("suppliers");
    expect(activeKey("/external-dealers")).toBe("externalDealers");
    expect(activeKey("/deal-outcomes")).toBe("history"); // opened from History (#627)
  });

  it("shows Rewards only while the rewards module is on (#440)", () => {
    expect(shownWith(MENU, { rewards: false }).map((i) => i.label)).not.toContain("Rewards");
    expect(shownWith(MORE_LIST, { rewards: false }).map((i) => i.to)).not.toContain("/rewards");
    expect(shownWith(MENU, { rewards: true }).map((i) => i.to)).toContain("/rewards");
  });

  it("keeps the enabled Trading desk in the desktop menu and the legacy list", () => {
    for (const menu of [MENU, MORE_LIST]) {
      expect(shownWith(menu, { rewards: true }).map((i) => i.to)).not.toContain("/trading-desk");
      expect(shownWith(menu, { rewards: false, tradingDesk: true }).map((i) => i.to)).toContain("/trading-desk");
    }
    expect(shownWith(MENU, { rewards: true, tradingDesk: true, covers: true, manager: true })).toEqual(MENU);
    const plain = shownWith(MENU, { rewards: true, tradingDesk: true }).map(i => i.to); // neither a cover agent nor a manager
    expect(plain).not.toContain("/my-covers");
    expect(plain).not.toContain("/external-dealers");
    expect(plain).toContain("/suppliers");
    expect(activeKey("/trading-desk")).toBe("tradingDesk");
    expect(activeTab("/trading-desk")).toBe("more");
  });

  it("puts sections without a tab under More on the phone", () => {
    expect(activeTab("/rewards")).toBe("more");
    expect(activeTab("/profile")).toBe("more");
    expect(activeTab("/submit")).toBe("getCover");
    expect(activeTab("/saved-drafts")).toBe("getCover");
    expect(activeTab("/history")).toBe("more");
    expect(activeTab("/deal-outcomes")).toBe("more");
    expect(activeTab("/suppliers")).toBe("more"); // opened from More and Profile (#627)
  });
});
