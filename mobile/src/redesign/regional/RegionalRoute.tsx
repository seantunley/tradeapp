/**
 * Regional reporting for a dealer who was given it (#972), opened from Profile: the dealer menu stays beside it. Each
 * screen has an address of its own (app/(app)/regional), so a refresh and the browser's Back keep the place. A regional
 * manager never mounts these: their sign-in has its own workspace (app/(app)/_layout).
 */
import React from "react";
import { Platform } from "react-native";
import { Redirect, useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { RegionalPages, type RegionalView } from "./RegionalPages";

export function RegionalRoute(view: RegionalView) {
  const { user } = useAuth();
  const router = useRouter();
  if (!user) return null; // still loading after a reload: decide once the account is known
  if (user.role !== "dealer" || !user.capabilities?.dealer_directory_read) return <Redirect href="/" />;
  const go = ({ tab, site }: RegionalView) => router.navigate((site ? { pathname: "/regional/team", params: site }
    : tab === "performance" ? "/regional/performance" : "/regional") as never);
  return <RegionalPages key={user.id} tabs title="Regional reporting" view={view} go={go}
    back={() => (Platform.OS === "web" && router.canGoBack() ? router.back() : go({ tab: "dealerships" }))} />;
}
