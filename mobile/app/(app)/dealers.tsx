import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/src/context/AuthContext";
import AdminUsersScreen from "@/src/features/admin-users/AdminUsersScreen";
import { useRouter } from "expo-router";
import AdminDealersScreen from "@/src/features/admin-dealers/AdminDealersScreen";

/** Admins get Accounts (#1081): dealerships, their people and the admins in one place. Regional managers keep their
 *  read-only directory until they move to their own workspace (#1048). */
export default function Dealers() {
  const router = useRouter();
  const { user } = useAuth();
  if (user?.role === "admin") {
    return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminUsersScreen onExit={() => router.back()} /></SafeAreaView>;
  }
  return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminDealersScreen onExit={() => router.back()} /></SafeAreaView>;
}
