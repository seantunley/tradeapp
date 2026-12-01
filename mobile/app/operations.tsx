import { useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { OperationsScreen } from "@/src/features/operations/OperationsScreen";
import { useOperationsData } from "@/src/features/operations/useOperationsData";

/** Admin-only operations page. The server enforces access; this only avoids polling for anyone else. */
export default function Operations() {
  const { user } = useAuth();
  const router = useRouter();
  const isAdmin = user?.role === "admin";
  const ops = useOperationsData(isAdmin);
  if (!isAdmin) return null;
  return <OperationsScreen ops={ops} onBack={() => router.replace("/(app)")} />;
}
