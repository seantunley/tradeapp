import { carName } from "@/src/utils/carName";
import { Image, Platform, Text, View } from "react-native";
import { useRouter } from "expo-router";
import GitCompare from "lucide-react-native/icons/git-compare";
import History from "lucide-react-native/icons/history";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Trash2 from "lucide-react-native/icons/trash-2";
import User from "lucide-react-native/icons/user";
import { buildDealerMessage, buildWhatsappUrl } from "@/src/utils/whatsapp";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { Badge, Button, ICON_STROKE, formatRand, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { waited } from "@/src/features/admin-overview/tasks";
import { photoUri } from "@/src/utils/vehicle-detail";

/** Top of an open submission: which car, who sent it, how long it has waited, and the actions on it. */
export function SubmissionHeader({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { selected, handleDelete, deleting, vinMatches, setVinCompareOpen } = screen;
  const nowMs = useNow();
  const router = useRouter();
  if (!selected) return null;
  const car =
    carName(selected.year, selected.make_name, selected.model_name) || "Vehicle details missing";
  const facts = [
    selected.derivative_name,
    selected.reference,
    typeof selected.mileage === "number" ? selected.mileage.toLocaleString("en-ZA") + " km" : null,
    selected.colour,
  ].filter(Boolean);
  const who = selected.dealer_name || selected.submitted_by_name;
  const wait = waited(selected.submitted_at || selected.created_at, nowMs);
  const whatsapp = () => {
    const url = buildWhatsappUrl(
      selected.dealer_phone!,
      buildDealerMessage({
        dealerFirstName: selected.dealer_first_name,
        reference: selected.reference,
        year: selected.year,
        make: selected.make_name,
        model: selected.model_name,
        derivative: selected.derivative_name,
        price: selected.price,
        priceNotes: selected.price_notes,
      }),
    );
    if (Platform.OS === "web") window.open(url, "_blank");
  };
  return (
    <View
      testID="admin-submission-header"
      style={{ gap: 14, paddingBottom: 20, marginBottom: 4, borderBottomWidth: 1, borderBottomColor: c.border }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 280, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Text
              accessibilityRole="header"
              style={{ color: c.text, fontSize: 26, fontWeight: "700", letterSpacing: -0.4 }}
            >
              {car}
            </Text>
            {selected.status === "priced" && selected.price != null ? (
              <Badge label={"Priced at " + formatRand(selected.price)} tone="ok" />
            ) : selected.status === "declined" ? (
              <Badge label="No offer made" tone="danger" />
            ) : (
              <Badge label={wait ? "Waiting " + wait : "Waiting for a price"} tone="warn" />
            )}
          </View>
          <Text style={{ color: c.textSecondary, fontSize: 14 }}>{facts.join(", ")}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {vinMatches.length ? (
            <Button
              testID="vin-compare-open-chip"
              icon={GitCompare}
              label={"Compare " + vinMatches.length + " earlier"}
              onPress={() => setVinCompareOpen(true)}
            />
          ) : null}
          <Button
            testID="admin-history-button"
            icon={History}
            label="History"
            accessibilityLabel="Audit history of this submission"
            onPress={() => router.push({ pathname: "/(app)/governance", params: { tab: "audit", collection: "submissions", entity_id: selected.id } })}
          />
          <Button
            testID="admin-delete-button"
            icon={Trash2}
            label="Delete"
            variant="danger"
            loading={deleting}
            onPress={handleDelete}
          />
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            overflow: "hidden",
            backgroundColor: c.cardElev,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {selected.submitter_profile_pic ? (
            <Image source={{ uri: photoUri(selected.submitter_profile_pic) }} style={{ width: 36, height: 36 }} />
          ) : (
            <User size={18} strokeWidth={ICON_STROKE} color={c.textSecondary} />
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>
            {who ? who : "Submitter not recorded"}
            {selected.company_name ? (
              <Text style={{ color: c.textSecondary, fontWeight: "400" }}>{", " + selected.company_name}</Text>
            ) : null}
          </Text>
          <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13 }}>
            {[selected.dealer_phone, selected.dealer_email].filter(Boolean).join(", ") ||
              "No contact details on the submission"}
          </Text>
        </View>
        {selected.dealer_phone ? (
          <Button
            testID="admin-whatsapp-button"
            icon={MessageCircle}
            label="WhatsApp dealer"
            size="small"
            onPress={whatsapp}
          />
        ) : null}
      </View>
    </View>
  );
}
