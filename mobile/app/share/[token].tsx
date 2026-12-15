/** A shared car's valuation details (#1092): public (PUBLIC_ROUTES in app/_layout.tsx), read only, no sign-in. The
 *  Car Feed fonts load first, as on the other public pages (FontGate). */
import { useLocalSearchParams } from "expo-router";

import { FontGate } from "@/src/redesign/auth/parts";
import { SharedValuation } from "@/src/redesign/share/SharedValuation";

export default function SharedValuationEntry() {
  const { token } = useLocalSearchParams<{ token: string }>();
  return token ? <FontGate><SharedValuation token={token} /></FontGate> : null;
}
