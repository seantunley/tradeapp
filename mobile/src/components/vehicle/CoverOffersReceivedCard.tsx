// -----------------------------------------------------------------------------
// CoverOffersReceivedCard — collapsible list of binding cover offers
// placed on this submission by pricing agents. Visible to the owning
// dealer + admins only (backend returns [] to everyone else).
//
// Feb 2027 refresh (Dave): renamed to "Trade Covers" on the dealer's
// Vehicle Detail screen, repositioned directly under My Offer, status
// badge added, WhatsApp CTA removed (read-only per spec). The old
// "Cover Offers Received" title is retained in the admin cockpit
// (CoverOffersReceivedCard is a shared component — the title is
// hard-coded here and both consumers use the same copy).
//
// Extracted from `/app/frontend/app/(app)/vehicle/[id].tsx` during the
// P3 modularization pass — Round C (Aug 2026).
// -----------------------------------------------------------------------------
import React from "react";
import { View, Text, Image } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import type { Submission } from "@/src/types/vehicle";
import { photoUri } from "@/src/utils/vehicle-detail";
import { sastLocaleString } from "@/src/utils/sast";

// Format ZAR amount with space thousand-separators per the Feb 2027
// Vehicle Detail styleguide (e.g. "180 000" not "180,000").
function formatZarSpaced(n: number): string {
  return n.toLocaleString("fr-FR").replace(/\u202F|\u00A0/g, " ");
}

// Status-badge palette. Keep this permissive — the backend `status`
// field is a free-form string today (`pending` / `accepted` /
// `expired` / `withdrawn` are the observed values); unknown values
// fall through to the neutral chip so new statuses never break the
// render.
function statusChip(status: string | undefined, danger: string, text: string) {
  const s = (status || "pending").toLowerCase();
  if (s === "accepted") return { label: "Accepted", tint: "#16A34A" };
  if (s === "expired") return { label: "Expired", tint: text + "88" };
  if (s === "withdrawn") return { label: "Withdrawn", tint: danger };
  return { label: "Pending", tint: "#F59E0B" };
}

export type CoverOffer = {
  id: string;
  price_zar: number;
  note?: string | null;
  status?: string;
  created_at: string;
  agent_name?: string | null;
  agent_phone?: string | null;
  agent_dealership_name?: string | null;
  agent_profile_pic?: string | null;
  binding_caveat?: string | null;
};

export type CoverOffersReceivedCardProps = {
  sub: Submission;
  coverOffers: CoverOffer[];
  isCoverMode: boolean;
  open: boolean;
  onToggle: () => void;
  colors: any;
  styles: any;
};

export function CoverOffersReceivedCard({
  sub,
  coverOffers,
  isCoverMode,
  open,
  onToggle,
  colors,
  styles,
}: CoverOffersReceivedCardProps) {
  if (!(coverOffers.length > 0 && !isCoverMode)) return null;

  return (
    <View style={styles.coverOffersBox} testID="cover-offers-received">
      <TouchableOpacity
        testID="cover-offers-toggle"
        style={styles.coverOffersHeader}
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={open ? "Collapse trade covers" : "Expand trade covers"}
      >
        <Ionicons name="shield-checkmark" size={18} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.coverOffersTitle} testID="trade-covers-title">
            Trade Covers ({coverOffers.length})
          </Text>
          {!open && coverOffers[0] ? (
            <Text style={styles.coverOffersPeek} numberOfLines={1}>
              Top: <Text style={{ color: colors.text, fontWeight: "800" }}>
                R {formatZarSpaced(coverOffers[0].price_zar)}
              </Text>
              {coverOffers[0].agent_name ? ` · ${coverOffers[0].agent_name}` : ""}
            </Text>
          ) : null}
        </View>
        <Ionicons
          name={open ? "chevron-up" : "chevron-down"}
          size={18}
          color={colors.textSecondary}
        />
      </TouchableOpacity>
      {open ? (
        <>
          <Text style={styles.coverOffersSub} testID="trade-covers-subtitle">
            Offers from other dealers on this vehicle.
          </Text>
          {coverOffers.map((c, idx) => {
            const chip = statusChip(c.status, colors.danger || "#DC2626", colors.text);
            const displayName =
              (c.agent_name && c.agent_name.trim()) ||
              (c.agent_dealership_name && c.agent_dealership_name.trim()) ||
              "Unnamed dealer";
            return (
              <View
                key={c.id}
                style={[
                  styles.coverOfferRow,
                  idx === coverOffers.length - 1 && { borderBottomWidth: 0 },
                ]}
                testID={`cover-offer-${c.id}`}
              >
                {c.agent_profile_pic ? (
                  <Image
                    source={{ uri: photoUri(c.agent_profile_pic) }}
                    style={styles.coverOfferAvatar}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={styles.coverOfferAvatarFallback}>
                    <Text style={styles.coverOfferAvatarInitial}>
                      {displayName.trim().charAt(0).toUpperCase()}
                    </Text>
                  </View>
                )}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.coverOfferPriceRow}>
                    <Text style={styles.coverOfferPrice} testID={`cover-offer-price-${c.id}`}>
                      R {formatZarSpaced(c.price_zar)}
                    </Text>
                    <View
                      style={[
                        styles.coverOfferStatusChip,
                        { borderColor: chip.tint + "99", backgroundColor: chip.tint + "22" },
                      ]}
                      testID={`cover-offer-status-${c.id}`}
                    >
                      <Text style={[styles.coverOfferStatusTxt, { color: chip.tint }]}>
                        {chip.label}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.coverOfferAgent} numberOfLines={1}>
                    {displayName}
                    {c.agent_dealership_name && c.agent_name
                      ? ` · ${c.agent_dealership_name}`
                      : ""}
                  </Text>
                  <Text style={styles.coverOfferDate}>
                    {sastLocaleString(new Date(c.created_at))}
                  </Text>
                  {c.note ? (
                    <Text style={styles.coverOfferNote}>{c.note}</Text>
                  ) : null}
                </View>
                {/* Action buttons intentionally omitted — Trade Covers
                    is read-only on the dealer's Vehicle Detail screen
                    per Feb 2027 spec. */}
              </View>
            );
          })}
          <View style={styles.coverOffersDisclaimer} testID="cover-offers-disclaimer">
            <Ionicons
              name="information-circle"
              size={14}
              color={colors.textSecondary}
              style={{ marginTop: 1 }}
            />
            <Text style={styles.coverOffersDisclaimerText}>
              All Cover Prices are subject to a physical inspection of the vehicle to ensure the vehicle is as per the valuation — please always confirm the cover with the dealer prior to going ahead with the deal.
            </Text>
          </View>
        </>
      ) : null}
    </View>
  );
}

export default CoverOffersReceivedCard;
