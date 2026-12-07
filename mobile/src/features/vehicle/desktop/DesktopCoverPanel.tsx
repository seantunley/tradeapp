import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, TextInput } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { confirmAsync } from "@/src/utils/vehicle-detail";
import { WEB_BADGE_TEAL } from "@/src/features/vehicle/webBadgeColours";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";

/** Cover mode panel, or pricing for admins (desktop). */
export function DesktopCoverPanel({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    dealOfferInput,
    isCoverMode,
    router,
    colors,
    coverMeta,
    coverPriceInput,
    setCoverPriceInput,
    placingCover,
    decliningCover,
    setPlacingCover,
    loadCoverMeta,
    setDecliningCover,
    fmtZar,
    setDealOfferInput,
    dealSaving,
    patchDeal,
    loadSub,
    setDealerOfferHistoryOpen,
    dealerOfferHistoryOpen,
    dealerOfferAmount,
    dealerOfferAt,
    canEditDealerOffer,
    parsedDealerOffer,
    dealerOfferDirty,
  } = view;
  return (
    <>
      {isCoverMode ? (
              <View style={webStyles.card} testID="web-vehicle-cover-price">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Cover Price</Text>
                  </View>
                  {coverMeta?.my_cover?.status === "declined" ? ( // the owner declined it; another price may be given (#442)
                    <View style={[webStyles.statusChip, webStyles.statusChipMuted]}>
                      <Text style={[webStyles.statusChipText, { color: "#F5B971" }]}>{coverMeta?.can_place === false ? "Declined" : "Declined · give another price"}</Text>
                    </View>
                  ) : coverMeta?.my_cover ? (
                    <View style={[webStyles.statusChip, webStyles.statusChipOk]}>
                      <Text
                      style={[webStyles.statusChipText, { color: "#4ADE80" }]}
                      >
                        Cover placed
                      </Text>
                    </View>
                  ) : (
                    <View style={[webStyles.statusChip, webStyles.statusChipMuted]}>
                      <Text
                        style={[webStyles.statusChipText, { color: "#B9B9B9" }]}
                      >
                        Not placed
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={webStyles.bigAmount}>
                  {coverMeta?.my_cover
                    ? `R${coverMeta.my_cover.price_zar.toLocaleString()}`
                    : "No cover yet"}
                </Text>
                <Text style={webStyles.cardBody}>
                  Binding subject to physical inspection.
                </Text>
                {coverMeta?.can_place === false ? ( // out of the live feed or concluded (#454): read-only
                  <Text style={webStyles.cardBody} testID="web-vehicle-cover-off-feed">
                    {coverMeta.my_cover ? offFeedMine(coverMeta.my_cover.status === "declined") : OFF_FEED}
                  </Text>
                ) : (
                <>
                <View style={webStyles.inputRow}>
                  <View style={webStyles.offerInputWrap}>
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-cover-price-input"
                      value={coverPriceInput}
                      onChangeText={(t) =>
                        setCoverPriceInput(formatMoneyString(t))
                      }
                      placeholder={
                        coverMeta?.my_cover ? "Update cover" : "Enter your cover"
                      }
                      placeholderTextColor="#B9B9B9"
                      style={webStyles.offerInput}
                      editable={!placingCover && !decliningCover}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-cover-price-submit"
                    disabled={placingCover || decliningCover || !coverMeta}
                    onPress={async () => {
                      if (!coverMeta) return;
                      const n = parseInt(
                        coverPriceInput.replace(/[^0-9]/g, ""),
                        10,
                      );
                      if (!n || n <= 0) {
                        toast.warning("Enter a valid amount", "Please enter your cover price in Rand.");
                        return;
                      }
                      const isUpdate = !!coverMeta.my_cover;
                      const proceed = await confirmAsync(
                        isUpdate
                          ? "Confirm cover update"
                          : "Confirm binding cover",
                        isUpdate
                          ? `Update your binding cover to R${n.toLocaleString()}. Cover remains binding subject to physical inspection.`
                          : `Cover of R${n.toLocaleString()}. Cover is binding subject to physical inspection and confirmation that all submission details are accurate.`,
                        "Confirm",
                      );
                      if (!proceed) return;
                      setPlacingCover(true);
                      try {
                        await apiFetch(`/api/submissions/${sub!.id}/covers`, {
                          method: "POST",
                          body: JSON.stringify({ price_zar: n }),
                        });
                        setCoverPriceInput("");
                        if (isUpdate) {
                          await loadCoverMeta();
                          toast.success("Cover updated", `Your binding cover is now R${n.toLocaleString()}. No additional charge for updates.`);
                        } else {
                          router.replace({
                            pathname: "/(app)/cover",
                            params: { tab: "given" },
                          });
                        }
                      } catch (e: any) {
                        toast.error("Couldn't save your cover", e);
                      } finally {
                        setPlacingCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      (placingCover || decliningCover || !coverMeta) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {placingCover ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {coverMeta?.my_cover ? "Update" : "Place Cover"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!coverMeta?.my_cover && coverMeta ? (
                  <Pressable
                    testID="web-vehicle-cover-price-decline"
                    disabled={placingCover || decliningCover}
                    onPress={async () => {
                      const proceed = await confirmAsync(
                        "Decline this cover?",
                        "You won't see this submission on your Available list again. You can restore it later from the Declined silo.",
                        "Decline",
                      );
                      if (!proceed) return;
                      setDecliningCover(true);
                      try {
                        await apiFetch(
                          `/api/cover/submissions/${sub!.id}/decline`,
                          { method: "POST" },
                        );
                        router.replace(
                          "/(app)/cover?tab=available" as never,
                        );
                      } catch (e: any) {
                        toast.error("Couldn't decline the cover", e);
                      } finally {
                        setDecliningCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { marginTop: 10 },
                      (placingCover || decliningCover) && webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {decliningCover ? (
                      <ActivityIndicator size="small" color="#F5F5F5" />
                    ) : (
                      <Text style={webStyles.secondaryBtnText}>
                        Decline cover
                      </Text>
                    )}
                  </Pressable>
                ) : null}
                </>
                )}
              </View>
            ) : (
  <View style={webStyles.card} testID="web-vehicle-my-offer">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="pricetag-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>My Offer</Text>
                  </View>
                  <View
                    style={[
                      webStyles.statusChip,
                      dealerOfferAmount
                        ? webStyles.statusChipOk
                        : webStyles.statusChipMuted,
                    ]}
                  >
                    <Text
                      style={[
                        webStyles.statusChipText,
                        {
                          color: dealerOfferAmount
                            ? "#4ADE80"
                            : colors.textSecondary,
                        },
                      ]}
                    >
                      {dealerOfferAmount ? "Offer set" : "No offer"}
                    </Text>
                  </View>
                </View>
                <Text style={webStyles.bigAmount}>
                  {dealerOfferAmount
                    ? fmtZar(dealerOfferAmount)
                    : "No offer yet"}
                </Text>
                {dealerOfferAt ? (
                  <Text style={webStyles.mutedLine}>
                    Recorded{" "}
                    {new Date(dealerOfferAt).toLocaleDateString("en-ZA")}
                  </Text>
                ) : null}
                <Text style={webStyles.cardBody}>
                  Your dealership&apos;s own offer to the seller.
                </Text>
                <View
                  style={[webStyles.inputRow, { flexDirection: "column", gap: 10 }]}
                >
                  <View
                    style={[webStyles.offerInputWrap, { alignSelf: "stretch" }]}
                  >
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-my-offer-input"
                      key={`offer-${String(dealerOfferAmount ?? "none")}`}
                      value={dealOfferInput}
                      onChangeText={(t) =>
                        setDealOfferInput(formatMoneyString(t))
                      }
                      placeholder="Enter amount"
                      placeholderTextColor="#8E8E8E"
                      style={webStyles.offerInput}
                      editable={canEditDealerOffer && !dealSaving}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-my-offer-save"
                    disabled={
                      !canEditDealerOffer || !dealerOfferDirty || dealSaving
                    }
                    onPress={async () => {
                      // Fix 2 — Use the same patchDeal as native, then
                      // defensively re-fetch the submission so the My
                      // Offer card ALWAYS reflects server truth even if
                      // the PATCH response body shape differs from the
                      // one patchDeal expects on this backend.
                      await patchDeal({ dealer_offer_zar: parsedDealerOffer });
                      try {
                        await loadSub();
                      } catch {
                        /* non-fatal; patchDeal already updated local state */
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      { alignSelf: "stretch" },
                      (!canEditDealerOffer ||
                        !dealerOfferDirty ||
                        dealSaving) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {dealSaving ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {dealerOfferAmount ? "Update offer" : "Set offer"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!canEditDealerOffer ? (
                  <Text style={webStyles.mutedLine}>
                    Only managerial users on this dealership can set the
                    offer.
                  </Text>
                ) : null}

                {/* Fix — Offer-update history. Native tree renders this
                    via DealerOfferCard; the web branch mirrors the same
                    data source (`deal.dealer_offer_history`) and the
                    same open/close state (`dealerOfferHistoryOpen`), so
                    no new state and no new API calls. Toggle only
                    surfaces when there are 2+ recorded amounts, exactly
                    like native. */}
                {(() => {
                  const offerHistory = (
                    ((sub as any)?.deal?.dealer_offer_history ||
                      []) as Array<{
                      price_zar: number;
                      at: string;
                      by_name?: string;
                    }>
                  )
                    .slice()
                    .reverse(); // newest first
                  if (offerHistory.length < 2) return null;
                  return (
                    <View style={{ marginTop: 10, gap: 8 }}>
                      <Pressable
                        testID="web-vehicle-my-offer-history-toggle"
                        onPress={() => setDealerOfferHistoryOpen((v) => !v)}
                        style={({ pressed }) => [
                          webStyles.historyToggle,
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        <Ionicons
                          name={
                            dealerOfferHistoryOpen
                              ? "chevron-up"
                              : "chevron-down"
                          }
                          size={13}
                          color={colors.textSecondary}
                        />
                        <Text style={webStyles.historyToggleText}>
                          {dealerOfferHistoryOpen ? "Hide" : "Show"} offer
                          history · {offerHistory.length} update
                          {offerHistory.length === 1 ? "" : "s"}
                        </Text>
                      </Pressable>
                      {dealerOfferHistoryOpen ? (
                        <View
                          style={webStyles.historyList}
                          testID="web-vehicle-my-offer-history-list"
                        >
                          {offerHistory.map((h, idx) => {
                            const isCurrent = idx === 0;
                            return (
                              <View
                                key={`${h.at}-${idx}`}
                                style={[
                                  webStyles.historyRow,
                                  isCurrent && {
                                    borderColor: WEB_BADGE_TEAL + "AA",
                                  },
                                ]}
                              >
                                <Text style={webStyles.historyAmount}>
                                  {fmtZar(h.price_zar)}
                                  {isCurrent ? (
                                    <Text
                                      style={{
                                        color: WEB_BADGE_TEAL,
                                        fontWeight: "800",
                                      }}
                                    >
                                      {"  "}· Current
                                    </Text>
                                  ) : null}
                                </Text>
                                <Text style={webStyles.historyMeta}>
                                  {new Date(h.at).toLocaleString("en-ZA")}
                                  {" · "}
                                  {h.by_name || "—"}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })()}
              </View>
            )}
    </>
  );
}
