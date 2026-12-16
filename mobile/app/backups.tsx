import React from "react";
import { Redirect, useIsFocused, useRouter } from "expo-router";
import { useNocLayout } from "@/src/features/admin-shell/nocLayout";
import { useAuth } from "@/src/context/AuthContext";

const BackupHost = React.lazy(() => import("@/src/features/backups/BackupHost"));

export default function Backups() {
  const { user } = useAuth();
  const focused = useIsFocused();
  const supported = useNocLayout();
  const router = useRouter();
  if (!focused || user?.role !== "admin") return null;
  if (!supported) return <Redirect href="/(app)" />;
  return (
    <React.Suspense fallback={null}>
      <BackupHost key={user.id} exit={() => (router.canGoBack() ? router.back() : router.replace("/(app)"))} />
    </React.Suspense>
  );
}
