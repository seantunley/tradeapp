import { lazy, Suspense, useSyncExternalStore } from "react";
import { useIsFocused, useRouter } from "expo-router";
import { FullNotice } from "@/src/components/feedback/FullNotice";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { DeskWorkspace } from "@/src/features/helpdesk/DeskWorkspace";
import { deskIsOwnApp, isHelpdesk } from "@/src/navigation/helpdesk";

// The sign-in page's own file, fetched only when it is needed: neither page carries the other's code.
const SignIn = lazy(() => import("./(auth)/login"));

/** Never mount dealer or admin pages here. Changing accounts also drops drafts and screenshots.
 *  In a browser this is its own installable app (#1554), so signing in and a wrong account are both dealt with here. */
export default function Helpdesk() {
  const { user, loading, unreachable, logout } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  if (loading || !focused) return null;
  if (user && isHelpdesk(user.role)) return <DeskWorkspace key={[user.id, user.role, generation].join("/")} user={user} />;
  if (!deskIsOwnApp() || unreachable) return null; // the root layout sends a phone elsewhere, and says there is no signal
  if (!user) return <Suspense fallback={null}><SignIn helpdesk /></Suspense>;
  return <FullNotice testID="helpdesk-other-account" title="This sign-in can’t open the help desk"
    text={`You’re signed in as ${user.email}. The help desk is for TradeApp support staff, with a sign-in of their own.`}
    action={{ label: "Sign out and switch", testID: "helpdesk-switch", onPress: () => void logout() }}
    other={{ label: "Open TradeApp", testID: "helpdesk-leave", onPress: () => router.replace("/") }} />;
}
