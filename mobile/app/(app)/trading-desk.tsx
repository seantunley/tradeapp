import React from "react";
import { Redirect } from "expo-router";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useAuth } from "@/src/context/AuthContext";
import { Page, PageHead } from "@/src/redesign/Page";
import { Btn, Empty } from "@/src/redesign/ui";
import { useScopeKey } from "@/src/redesign/useScopeKey";
import { useTradingDeskAccess } from "@/src/redesign/trading-desk/access";
import { TradingDesk } from "@/src/redesign/trading-desk/TradingDesk";

export default function TradingDeskRoute() {
  const { user } = useAuth();
  const scope = useScopeKey();
  const access = useTradingDeskAccess();
  if (user?.role !== "dealer") return <Redirect href="/" />;
  if (access.receiving || access.giving) return <TradingDesk key={scope} access={access} />;
  return <Page fit testID="trading-desk-unavailable">
    <PageHead title="Trading desk" />
    {access.loading ? <TradeAppLoading accessibilityLabel="Checking Trading desk access" /> : <Empty
      text={access.error ? "Couldn’t check Trading desk access." : "Trading desk is unavailable for this dealership."}>
      {access.error ? <Btn small kind="graphite" label="Retry" onPress={access.retry} /> : null}
    </Empty>}
  </Page>;
}
