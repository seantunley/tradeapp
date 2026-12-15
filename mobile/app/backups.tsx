import React from "react";
import { useIsFocused, useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";

const BackupHost = React.lazy(() => import("@/src/features/backups/BackupHost"));

export default function Backups() {
  const { user } = useAuth();
  const focused = useIsFocused();
  const router = useRouter();
  if (!focused || user?.role !== "admin") return null;
  return (
    <React.Suspense fallback={null}>
      <BackupHost key={user.id} exit={() => (router.canGoBack() ? router.back() : router.replace("/(app)"))} />
    </React.Suspense>
  );
}
