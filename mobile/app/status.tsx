import React from "react";
import { useIsFocused, useRouter } from "expo-router";
import { CockpitFrame } from "@/src/features/admin-shell/CockpitFrame";
import { useAuth } from "@/src/context/AuthContext";
import { StatusScreen } from "@/src/features/noc-status/StatusScreen";

/** Every NOC panel at a glance, on any screen size. Administrators only: the server checks on every read. */
export default function Status() {
  const { user } = useAuth();
  const focused = useIsFocused();
  const router = useRouter();
  if (!focused || user?.role !== "admin") return null;
  return <CockpitFrame key={user.id} active="status">
    <StatusScreen onOpen={(path) => router.push(path as never)}
      onBack={() => (router.canGoBack() ? router.back() : router.replace("/(app)"))} />
  </CockpitFrame>;
}
