/** Dealer portal redesign (#211): which menu item and phone tab each page lights up. */
import { describe, expect, it } from "@jest/globals";
import { activeKey, activeTab, MENU, TABS } from "@/src/redesign/nav";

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
  });

  it("puts sections without a tab under More on the phone", () => {
    expect(activeTab("/rewards")).toBe("more");
    expect(activeTab("/profile")).toBe("more");
    expect(activeTab("/submit")).toBe("more");
    expect(activeTab("/history")).toBe("history");
  });
});
