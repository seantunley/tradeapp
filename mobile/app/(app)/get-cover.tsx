/** Get cover uses the same phone hub in the installed PWA, browser and native apps. */
import React from "react";

import { GetCoverDesktop } from "@/src/redesign/getcover/GetCoverDesktop";
import { useDesk } from "@/src/redesign/tokens";

export default function GetCover() {
  if (useDesk()) return <GetCoverDesktop />;
  const { GetCoverApp } = require("@/src/redesign/getcover/GetCoverApp") as typeof import("@/src/redesign/getcover/GetCoverApp");
  return <GetCoverApp />;
}
