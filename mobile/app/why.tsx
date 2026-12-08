/** Why TradeApp (dealer portal redesign #211): a public page. Before the redesign is switched on it goes to sign in. */
import { Redirect } from "expo-router";

import { REDESIGN } from "@/src/redesign/tokens";
import { WhyRedesign } from "@/src/redesign/auth/WhyRedesign";

export default function WhyTradeApp() {
  return REDESIGN ? <WhyRedesign /> : <Redirect href="/(auth)/login" />;
}
