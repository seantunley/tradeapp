/** Dealer portal redesign (#211): which menu item and phone tab each page lights up. */
import { describe, expect, it } from "@jest/globals";
import { activeKey, activeTab, MENU, MORE_LIST, shownWith, TABS } from "@/src/redesign/nav";

describe("redesign navigation", () => {
  it("has the design's seven menu items and five tabs, in order", () => {
    expect(MENU.map((i) => i.label)).toEqual(["Home", "Get cover", "Give cover", "Submissions", "History", "VIN reports", "Rewards"]);
    expect(TABS.map((i) => i.label)).toEqual(["Home", "Submissions", "Give cover", "History", "More"]);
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
    expect(activeKey("/covers/abc")).toBe("getCover");
    expect(activeKey("/deal-outcomes")).toBe("history"); // opened from History (#627)
  });

  it("shows Rewards only while the rewards module is on (#440)", () => {
    expect(shownWith(MENU, { rewards: false }).map((i) => i.label)).not.toContain("Rewards");
    expect(shownWith(MORE_LIST, { rewards: false }).map((i) => i.to)).not.toContain("/rewards");
    expect(shownWith(MENU, { rewards: true })).toEqual(MENU);
  });

  it("puts sections without a tab under More on the phone", () => {
    expect(activeTab("/rewards")).toBe("more");
    expect(activeTab("/profile")).toBe("more");
    expect(activeTab("/submit")).toBe("more");
    expect(activeTab("/history")).toBe("history");
    expect(activeTab("/suppliers")).toBe("more"); // opened from More and Profile (#627)
  });
});
