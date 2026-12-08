/** Get cover (redesign #211, screen 02): the desktop page; on a phone, Get cover is the disc scan (#5b). */
import React from "react";
import { Platform, useWindowDimensions } from "react-native";
import { Redirect } from "expo-router";

import { GetCoverDesktop } from "@/src/redesign/getcover/GetCoverDesktop";
import { COLUMN, REDESIGN } from "@/src/redesign/tokens";

export default function GetCover() {
  const { width } = useWindowDimensions();
  if (!REDESIGN) return <Redirect href={"/submit" as never} />;
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <GetCoverDesktop /> : <Redirect href={"/scan" as never} />;
}
