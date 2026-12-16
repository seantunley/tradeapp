import { Image, Linking, Platform, Pressable, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { fonts } from "@/src/theme";
import FileText from "lucide-react-native/icons/file-text";
import GitCompare from "lucide-react-native/icons/git-compare";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Phone from "lucide-react-native/icons/phone";
import Trash2 from "lucide-react-native/icons/trash-2";
import UserRound from "lucide-react-native/icons/user-round";
import { carName } from "@/src/utils/carName";
import { buildDealerMessage, buildWhatsappUrl } from "@/src/utils/whatsapp";
import { photoUri } from "@/src/utils/vehicle-detail";
import { CHECK_SUBMISSION, feedLine } from "@/src/redesign/carStatus";
import { km } from "@/src/redesign/format";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { Badge, Button, ICON_STROKE, useAdminUi } from "@/src/features/admin-shell/ui";
import { Muted } from "./parts";
import { fullTime, headerState } from "./model";

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");

/**
 * Top of the car page (#1126): the car and where it stands (live feed, outcome, unseen, check), its facts, the
 * actions on it, and the dealer who loaded it with ways to reach them.
 */
export function CarHeader({ screen, now }: { screen: WebAdminDashboardVM; now: number }) {
  const { c } = useAdminUi();
  const { selected, handleDelete, deleting, vinMatches, vinCompareOpen, setVinCompareOpen, setSelectedId, setView } = screen;
  const { opening, open } = useAdminPdfOpener(selected?.id);
  if (!selected) return null;
  const car: Record<string, any> = selected;
  const title = carName(selected.year, selected.make_name, selected.model_name) || "Vehicle details missing";
  const state = headerState(car);
  const feed = feedLine(car, now);
  const facts = [
    selected.derivative_name,
    selected.reference,
    typeof selected.mileage === "number" ? km(selected.mileage) : null,
    selected.colour,
    `Loaded ${fullTime(car.submitted_at ?? selected.created_at)}`,
  ].filter(Boolean);
  const who = selected.dealer_name || selected.submitted_by_name;
  const where = [selected.company_name, car.dealership_province].filter(Boolean).join(" · ");
  const contact = [selected.dealer_phone, selected.dealer_email].filter(Boolean).join(" · ");
  const whatsapp = () => {
    const url = buildWhatsappUrl(selected.dealer_phone!, buildDealerMessage({
      dealerFirstName: selected.dealer_first_name, reference: selected.reference, year: selected.year,
      make: selected.make_name, model: selected.model_name, derivative: selected.derivative_name,
    }));
    if (Platform.OS === "web") window.open(url, "_blank");
  };
  return (
    <View testID="admin-submission-header" style={{ gap: 14, paddingBottom: 18, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Pressable accessibilityRole="link" testID="admin-car-back" onPress={() => setSelectedId(null)}>
          <Text style={{ color: c.textSecondary, fontSize: 13 }}>Submissions</Text>
        </Pressable>
        <Text style={{ color: c.textSecondary, fontSize: 13, fontFamily: fonts.mono }}>/  {selected.reference ?? ""}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 620, minWidth: 280, gap: 5 }}>{/* below ~1100 px the buttons drop under the title, as the mockup at 1280 */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: 26, fontWeight: "700", letterSpacing: -0.4 }}>{title}</Text>
            {feed ? <Badge label={feed} tone={feed.startsWith("In the live feed") ? "info" : "neutral"} testID="admin-feed-badge" /> : null}
            <Badge label={state.outcome} tone={state.outcome === "Deal done" ? "ok" : "neutral"} testID="admin-outcome-badge" />
            {state.unseen ? <Badge label="Vehicle unseen" tone="warn" testID="admin-unseen-banner" /> : null}
            {state.check ? <Badge label={CHECK_SUBMISSION} tone="warn" testID="admin-check-badge" /> : null}
          </View>
          <Muted>{facts.join(" · ")}</Muted>
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {vinMatches.length ? (
            <Button testID="vin-compare-open-chip" icon={GitCompare} label={`Earlier valuations (${vinMatches.length})`}
              onPress={() => setVinCompareOpen(!vinCompareOpen)} />
          ) : null}
          <Button testID="admin-trust-report-button" icon={FileText} label="Open Trust Report" loading={opening === "trust"} disabled={!!opening}
            onPress={() => open("trust", `/api/submissions/${encodeURIComponent(selected.id)}/valuation.pdf?t=${Date.now()}`, "Couldn't open the Trust Report")} />
          <Button testID="admin-delete-button" icon={Trash2} label="Delete" variant="danger" loading={deleting} onPress={handleDelete} />
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, overflow: "hidden", backgroundColor: c.cardElev, alignItems: "center", justifyContent: "center" }}>
          {selected.submitter_profile_pic ? (
            <Image source={{ uri: photoUri(selected.submitter_profile_pic) }} style={{ width: 36, height: 36 }} />
          ) : who ? (
            <Text style={{ color: c.text, fontSize: 13, fontWeight: "700" }}>{initials(who)}</Text>
          ) : (
            <UserRound size={18} strokeWidth={ICON_STROKE} color={c.textSecondary} />
          )}
        </View>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>
            {who || "Submitter not recorded"}
            {where ? <Text style={{ color: c.textSecondary, fontWeight: "400" }}>{", " + where}</Text> : null}
          </Text>
          <Muted>{contact || "No contact details on the submission"}</Muted>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {selected.dealer_phone ? (
            <>
              <Button testID="admin-call-button" icon={Phone} label="Call" size="small" onPress={() => Linking.openURL(`tel:${selected.dealer_phone}`)} />
              <Button testID="admin-whatsapp-button" icon={MessageCircle} label="WhatsApp" size="small" onPress={whatsapp} />
            </>
          ) : null}
          <Button testID="admin-open-account" label="Go to Accounts" size="small" onPress={() => setView("dealers")} />
        </View>
      </View>
    </View>
  );
}
