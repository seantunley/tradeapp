import React from "react";

import { SideContext } from "./side";
import { useDesk } from "./tokens";

/** A page for giving cover: its main buttons and choices are blue on a computer. The phone keeps its own look. */
export function GivingSide({ children }: { children: React.ReactNode }) {
  return <SideContext.Provider value={useDesk() ? "giving" : "getting"}>{children}</SideContext.Provider>;
}
