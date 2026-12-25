/** My Covers (#1536): the covers this dealer gave, a page of its own on the desktop. The phone keeps it under History. */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { GivingSide } from "@/src/redesign/GivingSide";
import { MyCoversRedesign } from "@/src/redesign/history/HistoryRedesign";
import { useDesk } from "@/src/redesign/tokens";

export default function MyCovers() {
  const { user } = useAuth();
  const desk = useDesk();
  if (!user) return null; // a cold link waits for the account
  const agent = user.role === "dealer" && !!(user.is_cover_agent ?? user.is_pricing_agent);
  if (!agent) return <Redirect href="/history" />;
  if (!desk) return <Redirect href="/history?tab=given" />;
  return <GivingSide><MyCoversRedesign /></GivingSide>;
}
