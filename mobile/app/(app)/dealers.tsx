import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/src/context/AuthContext";
import AdminUsersScreen from "@/src/features/admin-users/AdminUsersScreen";
import { useLocalSearchParams, useRouter } from "expo-router";
import AdminDealersScreen from "@/src/features/admin-dealers/AdminDealersScreen";

export default function Dealers() {
  const router = useRouter();
  const { user } = useAuth();
  const { view } = useLocalSearchParams<{ view?: string }>();
  if (view === "users" && user?.role === "admin") {
    return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminUsersScreen onExit={() => router.back()} /></SafeAreaView>;
  }
  return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminDealersScreen onExit={() => router.back()} /></SafeAreaView>;
}
