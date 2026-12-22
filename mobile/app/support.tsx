/**
 * Public Support page (#3b), reachable without signing in (PUBLIC_ROUTES in app/_layout.tsx). App Store Connect's
 * Support URL links here, so it must render a real page. The Car Feed screen only (#622: the classic one is retired).
 */
import { SupportRedesign } from "@/src/redesign/support/SupportRedesign";
import { useLocalSearchParams } from "expo-router";
import { validTicketId } from "@/src/features/helpdesk/api";

export default function SupportEntry() {
  const { ticket } = useLocalSearchParams();
  return <SupportRedesign initialTicket={validTicketId(ticket) ? ticket : undefined} />;
}
