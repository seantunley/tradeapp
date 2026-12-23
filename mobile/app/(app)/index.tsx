import { HomeRedesign } from "@/src/redesign/home/HomeRedesign";
import { useAuth } from "@/src/context/AuthContext";
import { HomeScreen } from "@/src/features/home/HomePanel";
import { useInAdminShell } from "@/src/features/admin-shell/inShell";

/** Dealers get the Car Feed Home (#622: the only dealer UI); admins on a phone or narrow web keep their Home. */
export default function HomeEntry() {
  const { user } = useAuth();
  const inShell = useInAdminShell();
  if (inShell) return null; // the shell draws its own dashboard here (#1505)
  return user?.role === "dealer" ? <HomeRedesign /> : <HomeScreen />;
}
