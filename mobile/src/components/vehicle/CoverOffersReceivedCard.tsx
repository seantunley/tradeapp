// -----------------------------------------------------------------------------
// CoverOffersReceivedCard — collapsible, read-only list of the covers
// placed on this car, on an admin's phone or narrow window. Dealers
// have their own covers screen (#622).
// -----------------------------------------------------------------------------
import React from "react";
import { View, Text, Image } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import type { Submission } from "@/src/types/vehicle";
import { photoUri } from "@/src/utils/vehicle-detail";
import { sastLocaleString } from "@/src/utils/sast";
import { coverStatus, isOpenCover } from "@/src/features/admin-dashboard/sections/car/model";

// Format ZAR amount with space thousand-separators per the Feb 2027
// Vehicle Detail styleguide (e.g. "180 000" not "180,000").
function formatZarSpaced(n: number): string {
  return n.toLocaleString("fr-FR").replace(/\u202F|\u00A0/g, " ");
}

// The cockpit's words for a cover's state, so a phone and the cockpit never disagree (#1499).
function statusChip(status: string | undefined, colors: any) {
  const { label, tone } = coverStatus({ status });
  const tint = { ok: "#16A34A", danger: colors.danger || "#DC2626", warn: "#B45309", info: colors.primary, neutral: colors.textSecondary }[tone];
  return { label, tint };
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
  // The highest of the covers still open: a declined or closed one is never the figure to go by.
  const top = coverOffers.filter(isOpenCover).reduce<CoverOffer | null>((best, c) => (best && best.price_zar >= c.price_zar ? best : c), null);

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
          {open ? null : top ? (
            <Text style={styles.coverOffersPeek} numberOfLines={1} testID="trade-covers-top">
              Top: <Text style={{ color: colors.text, fontWeight: "800" }}>
                R {formatZarSpaced(top.price_zar)}
              </Text>
              {top.agent_name ? ` · ${top.agent_name}` : ""}
            </Text>
          ) : (
            <Text style={styles.coverOffersPeek} numberOfLines={1} testID="trade-covers-top">No open covers</Text>
          )}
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
            const chip = statusChip(c.status, colors);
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
                    {sastLocaleString(c.created_at)}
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
