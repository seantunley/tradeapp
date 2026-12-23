import { useSyncExternalStore } from "react";
import { useIsFocused } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { DeskWorkspace } from "@/src/features/helpdesk/DeskWorkspace";
import { isHelpdesk } from "@/src/navigation/helpdesk";

/** Never mount dealer or admin pages here. Changing accounts also drops drafts and screenshots. */
export default function Helpdesk() {
  const { user, loading } = useAuth();
  const focused = useIsFocused();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  if (loading || !focused || !user || !isHelpdesk(user.role)) return null;
  return <DeskWorkspace key={[user.id, user.role, generation].join("/")} user={user} />;
}
