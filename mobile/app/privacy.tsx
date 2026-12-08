/**
 * Public Privacy Policy page (#3c), reachable without signing in (PUBLIC_ROUTES in app/_layout.tsx). App Store Connect
 * links here. The text lives in src/features/legal/privacyPolicy. The Car Feed screen only (#622: the classic one is retired).
 */
import { PrivacyRedesign } from "@/src/redesign/support/PrivacyRedesign";

export default function PrivacyEntry() {
  return <PrivacyRedesign />;
}
