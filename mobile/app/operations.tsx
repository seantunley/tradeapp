import { Redirect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { CockpitFrame } from "@/src/features/admin-shell/CockpitFrame";
import { useNocLayout } from "@/src/features/admin-shell/nocLayout";
import { useAuth } from "@/src/context/AuthContext";
import { OperationsScreen } from "@/src/features/admin-shell/OperationsPanel";
import { useOperationsData } from "@/src/features/operations/useOperationsData";

/** Admin-only operations page. The server enforces access; this only avoids polling for anyone else. */
export default function Operations() {
  const { user } = useAuth();
  const focused = useIsFocused();
  const supported = useNocLayout();
  if (!focused || user?.role !== "admin") return null;
  if (!supported) return <Redirect href="/(app)" />;
  return <CockpitFrame key={user.id} active="operations" rail><Console /></CockpitFrame>;
}

/** Drop all measurements and operator drafts when leaving this page or changing accounts. */
function Console() {
  const router = useRouter();
  const ops = useOperationsData(true);
  // From the NOC overview: straight to one panel (/operations?panel=billing), and back to where it was opened from.
  const { panel } = useLocalSearchParams<{ panel?: string }>();
  return <OperationsScreen ops={ops} panel={panel} onPanelClosed={() => (router.canGoBack() ? router.back() : router.replace("/status" as never))}
    onBackups={() => router.push("/backups" as never)} onBack={() => router.dismissTo("/(app)")} />; // the admin area already open below (#1505)
}
