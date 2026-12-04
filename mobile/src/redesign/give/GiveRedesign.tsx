/** Give cover browse (05): desktop at 1024 and wider on the web, phone otherwise. A car opens its detail. */
import React from "react";
import { Platform, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";

import { COLUMN } from "../tokens";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
import { useGiveCover } from "./useGiveCover";

export function GiveRedesign() {
  const g = useGiveCover();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const open = (c: { id: string }) => router.push(`/cover/${c.id}` as never);
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <GiveDesktop g={g} open={open} /> : <GiveMobile g={g} open={open} />;
}
