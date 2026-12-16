/** Regional reporting for a dealer who was given it (#972). A regional manager never gets here: see _layout. */
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { RegionalOverview } from "@/src/redesign/regional/RegionalOverview";

export default function Regional() {
  const { user } = useAuth();
  if (!user) return null; // still loading after a reload: decide once the account is known
  if (user.role !== "dealer" || !user.capabilities?.dealer_directory_read) return <Redirect href="/" />;
  return <RegionalOverview key={user.id} dealer />;
}
