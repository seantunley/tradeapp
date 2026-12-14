import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import AdminDealersScreen from "@/src/features/admin-dealers/AdminDealersScreen";

export default function Dealers() {
  const router = useRouter();
  return <SafeAreaView style={{ flex: 1 }} edges={["top"]}><AdminDealersScreen onExit={() => router.back()} /></SafeAreaView>;
}
