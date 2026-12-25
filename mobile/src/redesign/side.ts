/** The two sides of the business (owner, 25 Dec 2026, #1546): green is getting cover on your own cars, blue is giving
 * cover on another dealer's. The menu, the page's edge and the main buttons say which side a page is on. */
import { createContext, useContext } from "react";

import type { NavKey } from "./nav";
import { C, CONTROL } from "./tokens";

export type Side = "getting" | "giving";
export const SIDES: Record<Side, { accent: string; hover: string; tint: string }> = {
  getting: { accent: CONTROL.selected, hover: CONTROL.selectedHover, tint: "#213C32" },
  giving: { accent: C.sky, hover: "#ABD7FF", tint: "#1D3448" },
};

const OF: Partial<Record<NavKey, Side>> = {
  getCover: "getting", submissions: "getting", history: "getting", giveCover: "giving", myCovers: "giving",
};
/** Home, Trading desk and the tools serve both sides, so they have none. */
export const sideOf = (key: NavKey | ""): Side | undefined => (key ? OF[key] : undefined);

/** Set once per page, never from the address, so moving between open pages draws no button again. */
export const SideContext = createContext<Side>("getting");
export const useSideColors = () => SIDES[useContext(SideContext)];
