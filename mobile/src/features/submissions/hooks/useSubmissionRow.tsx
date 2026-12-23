import { sastDay } from "@/src/utils/sast";
import { modelLabel } from "@/src/utils/carName";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type Submission, resolveSubMmCode, fmtKm, fmtMoneyZar } from "@/src/features/submissions/model";
import { QueuePhoto } from "@/src/features/admin-shell/QueuePhoto";
import { v2Styles } from "@/src/features/submissions/styles";
import type { useSubmissionsData } from "@/src/features/submissions/hooks/useSubmissionsData";

/** Renders one submission row in the phone list. */
export function useSubmissionRow(prev: ReturnType<typeof useSubmissionsData>) {
  const {
    colors,
    styles,
    router,
  } = prev;
  const renderItem = ({ item }: { item: Submission }) => {
    // Feb 2027 redesign: image-forward card with a clean hierarchy —
    // hero photo → small TA-ref → bold year+make → model+trim → tight
    // mileage/colour meta → submitter line → prominent Dealer Offer bar.
    // The deal-outcome chip, "SUBJECT TO VIEW" ribbon, and condition
    // rating were removed from this card — the filter tile silo tells
    // the admin where the submission sits, and condition lives on
    // the vehicle detail screen instead.
    const titleTop = [item.year, item.make_name].filter(Boolean).join(" ") || "Vehicle";
    const titleBottom = item.derivative_name || modelLabel(item.model_name);
    const _mmCode = resolveSubMmCode(item);

    // Native-only redesign (Feb 2026 brief) — compact horizontal card
    // with charcoal palette, off-white DEALER OFFER strip, ref ID at top of
    // text column. Renders only on iOS/Android; web paths fall through
    // to the existing vertical-hero card below (byte-identical).
    if (Platform.OS !== "web") {
      const submitterName = item.dealer_name;
      const submitterRole = item.company_name;
      const dateStr = sastDay(item.created_at);
      return (
        <TouchableOpacity
          testID={`submission-card-${item.id}`}
          style={v2Styles.card}
          onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
          activeOpacity={0.9}
        >
          <View style={v2Styles.cardBody}>
            {item.reference ? (
              <Text style={v2Styles.refTop} testID="submission-ref-badge">{item.reference}</Text>
            ) : null}
            <View style={v2Styles.topRow}>
              <QueuePhoto car={item} style={v2Styles.thumbWrap}>
                {(uri) => uri ? (
                  <Image source={{ uri }} style={v2Styles.thumb} resizeMode="cover" />
                ) : (
                  <View style={[v2Styles.thumb, v2Styles.thumbEmpty]}>
                    <Ionicons name="car-outline" size={28} color="#B9B9B9" />
                  </View>
                )}
              </QueuePhoto>
              <View style={v2Styles.topInfo}>
                <Text style={v2Styles.titleYm} testID="submission-title">
                  {titleTop}
                </Text>
                {titleBottom ? (
                  <Text style={v2Styles.titleDeriv}>{titleBottom}</Text>
                ) : null}
                {_mmCode ? (
                  <Text style={v2Styles.mmCode} testID="submission-mm-code-big">MM {_mmCode}</Text>
                ) : null}
              </View>
            </View>
            <View style={v2Styles.metaRow}>
              <View style={v2Styles.metaItem}>
                <Ionicons name="speedometer-outline" size={13} color="#B9B9B9" />
                <Text style={v2Styles.metaTxt}>{fmtKm(item.mileage)}</Text>
              </View>
              {item.colour ? (
                <View style={v2Styles.metaItem}>
                  <Ionicons name="color-palette-outline" size={13} color="#B9B9B9" />
                  <Text style={v2Styles.metaTxt}>{item.colour}</Text>
                </View>
              ) : null}
            </View>
            {(submitterName || dateStr) ? (
              <>
                <View style={v2Styles.divider} />
                {submitterName ? (
                  <Text style={v2Styles.submitter}>
                    {submitterName}{submitterRole ? ` · ${submitterRole}` : ""}
                  </Text>
                ) : null}
                {dateStr ? <Text style={v2Styles.dateLine}>{dateStr}</Text> : null}
              </>
            ) : null}
          </View>
          <View style={v2Styles.offerStrip} testID="submission-my-offer">
            <Text style={v2Styles.offerLabel}>DEALER OFFER</Text>
            {item.dealer_offer_zar != null ? (
              <Text style={v2Styles.offerAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={v2Styles.offerAmountMuted}>Not set</Text>
            )}
          </View>
        </TouchableOpacity>
      );
    }

    return (
      <TouchableOpacity
        testID={`submission-card-${item.id}`}
        style={styles.card}
        onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
        activeOpacity={0.9}
      >
        {/* Hero photo — full card width, 16:9ish. Rounded top matches
            the card radius via the parent's overflow:"hidden". */}
        <QueuePhoto car={item} style={styles.heroImgWrap} testID="submission-hero">
          {(uri) => (
            <>
              {uri ? (
                <Image source={{ uri }} style={styles.heroImg} resizeMode="cover" />
              ) : (
                <View style={[styles.heroImg, styles.heroImgEmpty]}>
                  <Ionicons name="car-outline" size={48} color={colors.textDisabled} />
                </View>
              )}
              {item.reference ? (
                <View style={styles.heroRefBadge} testID="submission-ref-badge">
                  <Text style={styles.heroRefBadgeTxt}>{item.reference}</Text>
                </View>
              ) : null}
            </>
          )}
        </QueuePhoto>

        <View style={styles.cardBody}>
          {/* Title stack — bold year+make on line 1, regular model+trim on line 2. */}
          <Text style={styles.cardTitleBig} numberOfLines={1} testID="submission-title">
            {titleTop}
          </Text>
          {titleBottom ? (
            <Text style={styles.cardSubtitleBig} numberOfLines={2}>
              {titleBottom}
            </Text>
          ) : null}
          {_mmCode ? (
            <Text style={styles.cardMmLine} testID="submission-mm-code-big">
              MM {_mmCode}
            </Text>
          ) : null}

          {/* Clean meta row — mileage + colour only. */}
          <View style={styles.cleanMetaRow}>
            <View style={styles.cleanMetaItem}>
              <Ionicons name="speedometer-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.cleanMetaTxt}>{fmtKm(item.mileage)}</Text>
            </View>
            {item.colour ? (
              <View style={styles.cleanMetaItem}>
                <Ionicons name="color-palette-outline" size={13} color={colors.textSecondary} />
                <Text style={styles.cleanMetaTxt}>{item.colour}</Text>
              </View>
            ) : null}
          </View>

          {/* Submitter + date */}
          {item.dealer_name ? (
            <View style={styles.dealerRow}>
              <Ionicons name="business-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.dealerText} numberOfLines={1}>
                {item.dealer_name}
                {item.company_name ? ` · ${item.company_name}` : ""}
                {item.created_at ? ` · ${sastDay(item.created_at)}` : ""}
              </Text>
            </View>
          ) : null}
          {/* Dealer Offer bar — the headline bottom-of-card affordance.
              Full-width, emerald accent, visually heavier than any
              other row. "Not set" when the dealer hasn't recorded an
              offer yet. */}
          <View style={styles.myOfferBar} testID="submission-my-offer">
            <View style={styles.myOfferDot} />
            <Text style={styles.myOfferLabel}>DEALER OFFER</Text>
            {item.dealer_offer_zar != null ? (
              <Text style={styles.myOfferAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={styles.myOfferAmountMuted}>Not set</Text>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return {
    renderItem,
  };
}
