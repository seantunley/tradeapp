import { Redirect, useIsFocused, useRouter } from "expo-router";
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
  return <Console key={user.id} />;
}

/** Drop all measurements and operator drafts when leaving this page or changing accounts. */
function Console() {
  const router = useRouter();
  const ops = useOperationsData(true);
  return <OperationsScreen ops={ops} onBackups={() => router.push("/backups" as never)} onBack={() => router.replace("/(app)")} />;
}
