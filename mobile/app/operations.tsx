import { useIsFocused, useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { OperationsScreen } from "@/src/features/admin-shell/OperationsPanel";
import { useOperationsData } from "@/src/features/operations/useOperationsData";

/** Admin-only operations page. The server enforces access; this only avoids polling for anyone else. */
export default function Operations() {
  const { user } = useAuth();
  const focused = useIsFocused();
  return focused && user?.role === "admin" ? <Console key={user.id}/> : null;
}

/** Drop all measurements and operator drafts when leaving this page or changing accounts. */
function Console() {
  const router = useRouter();
  const ops = useOperationsData(true);
  return <OperationsScreen ops={ops} onBackups={() => router.push("/backups" as never)} onBack={() => router.replace("/(app)")} />;
}
