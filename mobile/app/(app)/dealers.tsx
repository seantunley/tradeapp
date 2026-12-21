import { SafeAreaView } from "react-native-safe-area-context";
import { Redirect, useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { deferScreen } from "@/src/features/admin-shell/deferScreen";

// Match the dashboard's dynamic import so both admin routes share one on-demand chunk.
const AdminUsersScreen = deferScreen(() => import("@/src/features/admin-users/AdminUsersScreen").then(module => module.default));

/** Cockpit > Accounts (#1081): dealerships, their people and the admins in one place. Admins only: the old dealer
 *  screen is gone, and regional managers have their own workspace (#1048, see _layout), so anyone else goes home. */
export default function Dealers() {
  const router = useRouter();
  const { user } = useAuth();
  if (!user) return null; // still loading after a reload: decide once the account is known
  if (user.role !== "admin") return <Redirect href="/" />;
  return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminUsersScreen onExit={() => router.back()} /></SafeAreaView>;
}
