import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatZAR } from "@/src/utils/format";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";

/** Admin tools and vendor report notes (phone). */
export function MobileAdminTools({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    colors,
    sub,
    isAdmin,
    setPriceInput,
    setNotesInput,
    setChangeCommentInput,
    setPriceModal,
    setDeclineModal,
    declining,
  } = view;
  return (
    <>
      {/* ---------- 4. Advertising Blurb — moved below Deal Outcome
            in the Feb 2027 refresh. See the new slot after
            DealOutcomeCard; the card now renders ONLY when
            effectiveDealDone === true (no locked state). ---------- */}

        {/* VIN-Linked Reports was previously rendered here; moved below
            Market Values as part of the Feb 2027 reorder. */}

        {/* CarTrust PDF ordering is now rendered inline in the "Order a
            VIN-Linked Report" section above — the standalone card was
            removed at the user's request. */}

        {/* Kredo VIN accident / claim history is also now rendered
            inline in the unified "Order a VIN-Linked Report" section
            above so ordering, cost display (R100), pending/delivered
            pill and the View modal are visually consistent with every
            other VIN-linked report. The standalone panel that lived
            here previously has been retired. */}

        {/* Dealer info for admin */}
        {isAdmin && sub.dealer_name ? (
          // Submitted By is rendered near the top of the page (right after
          // the reference badge). Keeping this placeholder here so the
          // component tree remains stable during future edits.
          null
        ) : null}

        {/* Admin pricing actions — moved from the floating footer down to
            the bottom of the scroll content per user request, so admins
            scroll through the full submission before making an offer. */}

        {/* Market Values was previously rendered here; moved above as
            part of the Feb 2027 reorder (My Offer → Market Values →
            VIN-Linked Report → Advertising Blurb → Deal). */}

        {/* NOTE: BMW factory options used to have its own admin-only card
            here. It has been moved into "Order a VIN-Linked Report" below
            so any dealer with a BMW-group vehicle can purchase the R10
            factory-options lookup like any other VIN report. The result
            still gets cached on `submission.bimmer_spec` so the valuation
            PDF continues to include it. */}

        {isAdmin ? (
          <>
            <Text style={styles.sectionTitle}>Admin Pricing</Text>
            <View style={styles.adminActionBox} testID="admin-pricing-inline">
              {sub.status === "priced" && sub.price != null ? (
                <View style={styles.adminCurrentPrice}>
                  <Text style={styles.adminCurrentPriceLabel}>CURRENT OFFER</Text>
                  <Text style={styles.adminCurrentPriceValue}>{formatZAR(sub.price)}</Text>
                </View>
              ) : null}
              <TouchableOpacity
                testID="offer-price-button"
                style={styles.priceBtn}
                onPress={() => {
                  setPriceInput(sub.price ? formatMoneyString(String(sub.price)) : "");
                  setNotesInput(sub.price_notes || "");
                  setChangeCommentInput("");
                  setPriceModal(true);
                }}
              >
                <Ionicons name="pricetag" size={18} color={colors.onPrimary} />
                <Text style={styles.priceBtnText}>
                  {sub.status === "priced" ? "Update Price" : "Offer Price"}
                </Text>
              </TouchableOpacity>
              {sub.status !== "priced" ? (
                <TouchableOpacity
                  testID="decline-offer-button"
                  style={styles.declineBtn}
                  onPress={() => setDeclineModal(true)}
                  disabled={declining}
                >
                  {declining ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <>
                      <Ionicons name="close-circle-outline" size={18} color={colors.text} />
                      <Text style={styles.declineBtnText}>
                        {sub.status === "declined" ? "Declined" : "Cannot Offer"}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}
    </>
  );
}
