/** A shared car's valuation details (#1092): public (PUBLIC_ROUTES in app/_layout.tsx), read only, no sign-in. */
import { useLocalSearchParams } from "expo-router";

import { SharedValuation } from "@/src/redesign/share/SharedValuation";

export default function SharedValuationEntry() {
  const { token } = useLocalSearchParams<{ token: string }>();
  return token ? <SharedValuation token={token} /> : null;
}
