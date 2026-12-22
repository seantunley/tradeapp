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
    isAdmin,
    width,
  } = prev;
  const renderItem = ({ item }: { item: Submission }) => {
    // Feb 2027 redesign: image-forward card with a clean hierarchy —
    // hero photo → small TA-ref → bold year+make → model+trim → tight
    // mileage/colour meta → submitter line → prominent My Offer bar.
    // The deal-outcome chip, "SUBJECT TO VIEW" ribbon, and condition
    // rating were removed from this card — the filter tile silo tells
    // the dealer where the submission sits, and condition lives on
    // the vehicle detail screen instead.
    const titleTop = [item.year, item.make_name].filter(Boolean).join(" ") || "Vehicle";
    const titleBottom = item.derivative_name || modelLabel(item.model_name);
    const _mmCode = resolveSubMmCode(item);

    // Change 20a — on web ≥1200 use the horizontal row layout
    // (thumb 160×120, info, mileage+ref, MY OFFER right-aligned).
    // Keeps the vertical hero card everywhere else so native and
    // narrow web stay pixel-identical to today.
    const isWideWebList = Platform.OS === "web" && width >= 1200;
    if (isWideWebList) {
      const submitterLine = isAdmin
        ? [item.dealer_name, item.company_name].filter(Boolean).join(" · ")
        : [item.submitted_by_name, item.submitted_by_job_title].filter(Boolean).join(" · ");
      const dateStr = sastDay(item.created_at);
      return (
        <TouchableOpacity
          testID={`submission-card-${item.id}`}
          style={styles.rowCard}
          onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
          activeOpacity={0.92}
        >
          <QueuePhoto car={item} style={styles.rowThumbWrap}>
            {(uri) => uri ? (
              <Image source={{ uri }} style={styles.rowThumb} resizeMode="cover" />
            ) : (
              <View style={[styles.rowThumb, styles.rowThumbEmpty]}>
                <Ionicons name="car-outline" size={28} color={colors.textDisabled} />
              </View>
            )}
          </QueuePhoto>
          <View style={styles.rowInfo}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {titleTop}
            </Text>
            {titleBottom ? (
              <Text style={styles.rowSubtitle} numberOfLines={2}>
                {titleBottom}
              </Text>
            ) : null}
            {_mmCode ? (
              <Text style={styles.rowMmLine} testID="submission-mm-code">
                MM {_mmCode}
              </Text>
            ) : null}
            {(submitterLine || dateStr) ? (
              <View style={styles.rowSubmitterLine}>
                <Ionicons
                  name={isAdmin ? "business-outline" : "person-circle-outline"}
                  size={12}
                  color={colors.textSecondary}
                />
                <Text style={styles.rowSubmitterTxt} numberOfLines={1}>
                  {[submitterLine, dateStr].filter(Boolean).join(" · ")}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.rowMeta}>
            <View style={styles.rowMetaChip}>
              <Ionicons name="speedometer-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.rowMetaTxt}>{fmtKm(item.mileage)}</Text>
            </View>
            {item.colour ? (
              <View style={styles.rowMetaChip}>
                <Ionicons name="color-palette-outline" size={13} color={colors.textSecondary} />
                <Text style={styles.rowMetaTxt}>{item.colour}</Text>
              </View>
            ) : null}
            {item.reference ? (
              <Text style={styles.rowRef} testID="submission-ref-badge">{item.reference}</Text>
            ) : null}
          </View>
          <View style={styles.rowOffer} testID="submission-my-offer">
            <Text style={styles.rowOfferLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
            {item.dealer_offer_zar != null ? (
              <Text style={styles.rowOfferAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={styles.rowOfferAmountMuted}>Not set</Text>
            )}
          </View>
        </TouchableOpacity>
      );
    }

    // Native-only redesign (Feb 2026 brief) — compact horizontal card
    // with charcoal palette, off-white MY OFFER strip, ref ID at top of
    // text column. Renders only on iOS/Android; web paths fall through
    // to the existing vertical-hero card below (byte-identical).
    if (Platform.OS !== "web") {
      const submitterName = isAdmin ? item.dealer_name : item.submitted_by_name;
      const submitterRole = isAdmin ? item.company_name : item.submitted_by_job_title;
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
            <Text style={v2Styles.offerLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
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

          {/* Submitter + date — admin sees dealership, dealer sees the
              teammate who captured the valuation. */}
          {isAdmin && item.dealer_name ? (
            <View style={styles.dealerRow}>
              <Ionicons name="business-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.dealerText} numberOfLines={1}>
                {item.dealer_name}
                {item.company_name ? ` · ${item.company_name}` : ""}
                {item.created_at ? ` · ${sastDay(item.created_at)}` : ""}
              </Text>
            </View>
          ) : null}
          {!isAdmin && item.submitted_by_name ? (
            <View style={styles.dealerRow}>
              <Ionicons name="person-circle-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.dealerText} numberOfLines={1}>
                {item.submitted_by_name}
                {item.submitted_by_job_title ? ` · ${item.submitted_by_job_title}` : ""}
                {item.created_at ? ` · ${sastDay(item.created_at)}` : ""}
              </Text>
            </View>
          ) : null}

          {/* MY OFFER bar — the headline bottom-of-card affordance.
              Full-width, emerald accent, visually heavier than any
              other row. "Not set" when the dealer hasn't recorded an
              offer yet. Admins see the dealership's offer under the
              same bar but labelled "Dealer Offer". */}
          <View style={styles.myOfferBar} testID="submission-my-offer">
            <View style={styles.myOfferDot} />
            <Text style={styles.myOfferLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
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
