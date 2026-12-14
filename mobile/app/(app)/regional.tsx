/**
 * Regional reporting for a dealer who was given it (#972), opened from Profile: the dealer menu stays beside it. The
 * address holds the list and the dealership shown, so a refresh and the browser's Back keep the place. A regional
 * manager never mounts this page: their sign-in has its own workspace (app/(app)/_layout).
 */
import React from "react";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { RegionalPages, type RegionalView } from "@/src/redesign/regional/RegionalPages";

export default function Regional() {
  const { user } = useAuth();
  const router = useRouter();
  const { view, team, name } = useLocalSearchParams<{ view?: string; team?: string; name?: string }>();
  if (!user) return null; // still loading after a reload: decide once the account is known
  if (user.role !== "dealer" || !user.capabilities?.dealer_directory_read) return <Redirect href="/" />;
  const go = ({ tab, site }: RegionalView) => router.push({ pathname: "/regional",
    params: { view: tab === "performance" ? tab : undefined, team: site?.id, name: site?.name } } as never);
  return <RegionalPages key={user.id} tabs title="Regional reporting" go={go}
    view={{ tab: view === "performance" ? view : "dealerships", site: team ? { id: team, name: name || "Dealership" } : undefined }} />;
}
