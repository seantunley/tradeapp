import { HomeRedesign } from "@/src/redesign/home/HomeRedesign";
import { useAuth } from "@/src/context/AuthContext";
import { HomeScreen } from "@/src/features/home/HomePanel";

/** Dealers get the Car Feed Home (#622: the only dealer UI); admins on a phone or narrow web keep their Home. */
export default function HomeEntry() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <HomeRedesign /> : <HomeScreen />;
}
