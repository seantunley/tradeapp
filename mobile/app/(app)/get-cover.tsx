/** Get cover (redesign #211, screen 02): native capture hub, desktop page or narrow browser disc scan. */
import React from "react";
import { Platform, useWindowDimensions } from "react-native";
import { Redirect } from "expo-router";

import { GetCoverDesktop } from "@/src/redesign/getcover/GetCoverDesktop";
import { COLUMN } from "@/src/redesign/tokens";

export default function GetCover() {
  const { width } = useWindowDimensions();
  if (Platform.OS === "ios" || Platform.OS === "android") {
    const { GetCoverApp } = require("@/src/redesign/getcover/GetCoverApp") as typeof import("@/src/redesign/getcover/GetCoverApp");
    return <GetCoverApp />;
  }
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <GetCoverDesktop /> : <Redirect href={"/scan" as never} />;
}
