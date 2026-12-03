/**
 * Public "Why TradeApp" page (3d, #193). Shown with the trade-flow redesign; without it the footer's "Why Trade App"
 * link still goes to Support, so this route sends anyone who lands here there too.
 */
import React from "react";
import { Redirect } from "expo-router";
import { TRADE_FLOW_REDESIGN } from "@/src/features/flags";
import { TradeWhy } from "@/src/features/help/TradeWhy";

export default function Why() {
  return TRADE_FLOW_REDESIGN ? <TradeWhy /> : <Redirect href="/support" />;
}
