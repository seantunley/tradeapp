import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Image, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import { formatMoneyInput } from "@/src/utils/format";
import { fmtZar } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Right rail on wide screens: price controls and history. */
export function SubmissionRightRail({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    selected,
    openPriceUpdate,
    priceInput,
    setPriceInput,
    priceSubmitting,
    handlePrice,
    notesInput,
    setNotesInput,
  } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <View style={styles.subDetailRightRail} testID="admin-sub-right-rail">
                  {/* TU Values */}
                  <TuValuesCard
                    testIdPrefix="admin-market-values"
                    vin={(selected as any).vin}
                    licenseNumber={(selected as any).license_number}
                    onRefresh={() => { /* read-only admin surface */ }}
                    state={
                      selected.market_values?.status === "ok"
                        ? "ok"
                        : selected.market_values?.status === "error"
                          ? "error"
                          : selected.market_values?.status === "loading"
                            ? "loading"
                            : "idle"
                    }
                    error={selected.market_values?.error ?? null}
                    snapshot={{
                      mmCode:
                        selected.market_values?.mm_code ??
                        (selected as any)?.tu_values_mm_code ??
                        (selected as any)?.mm_code ??
                        null,
                      newListPriceZar: selected.market_values?.new_list_price_zar ?? null,
                      tradeZar: selected.market_values?.trade_price_zar ?? null,
                      retailZar: selected.market_values?.retail_price_zar ?? null,
                      fetchedAt: selected.market_values?.fetched_at ?? null,
                    }}
                  />

                  {/* Admin Pricing (Price Offer + Offer History) */}
                  <View style={styles.priceBox}>
                    <View style={styles.priceBoxHeader}>
                      <Text style={styles.boxTitle}>PRICE OFFER</Text>
                      {selected.status === "priced" && selected.price !== null ? (
                        <Text style={styles.priceBadge}>R {selected.price?.toLocaleString()}</Text>
                      ) : null}
                    </View>
                    {selected.status === "priced" && selected.price !== null ? (
                      <View>
                        {selected.price_notes ? (
                          <Text style={styles.priceNotesReadout} numberOfLines={4}>
                            {selected.price_notes}
                          </Text>
                        ) : null}
                        <TouchableOpacity
                          testID="admin-open-price-update"
                          style={styles.priceUpdateBtn}
                          onPress={openPriceUpdate}
                        >
                          <Ionicons name="create-outline" size={16} color="#fff" />
                          <Text style={styles.priceUpdateBtnText}>Update Price</Text>
                        </TouchableOpacity>
                        <Text style={styles.priceUpdateHint}>
                          A reason for the change is required and will be logged in
                          the price history.
                        </Text>
                      </View>
                    ) : (
                      <>
                        <View style={styles.priceInputRow}>
                          <View style={styles.priceInputWrap}>
                            <Text style={styles.currencyLabel}>R</Text>
                            <TextInput
                              testID="admin-price-input"
                              style={styles.priceInput}
                              value={priceInput}
                              onChangeText={(t) => setPriceInput(formatMoneyInput(t))}
                              placeholder="Enter price"
                              placeholderTextColor={colors.textDisabled}
                              keyboardType="numeric"
                            />
                          </View>
                          <TouchableOpacity
                            testID="admin-send-offer-button"
                            style={[styles.sendBtn, priceSubmitting && { opacity: 0.6 }]}
                            onPress={handlePrice}
                            disabled={priceSubmitting}
                          >
                            {priceSubmitting ? (
                              <ActivityIndicator size="small" color="#fff" />
                            ) : (
                              <Text style={styles.sendBtnText}>SEND OFFER</Text>
                            )}
                          </TouchableOpacity>
                        </View>
                        <TextInput
                          testID="admin-notes-input"
                          style={styles.notesInput}
                          value={notesInput}
                          onChangeText={setNotesInput}
                          placeholder="Notes for dealer (optional)"
                          placeholderTextColor={colors.textDisabled}
                          multiline
                        />
                      </>
                    )}
                  </View>

                  {/* Offer History (TradeAPP audit trail) */}
                  {selected.price_history && selected.price_history.length > 0 ? (
                    <View style={styles.analysisBox}>
                      <Text style={styles.boxTitle}>OFFER HISTORY</Text>
                      {selected.price_history.map((p, i) => (
                        <View key={p.id || i} style={styles.offerRow}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.offerPrice}>
                              {fmtZar(p.new_price)}
                              {p.previous_price != null ? (
                                <Text style={styles.offerNote}>
                                  {"   was "}{fmtZar(p.previous_price)}
                                </Text>
                              ) : null}
                            </Text>
                            {p.comment ? (
                              <Text style={styles.offerNote}>{p.comment}</Text>
                            ) : null}
                            {p.new_notes ? (
                              <Text style={styles.offerNote}>{p.new_notes}</Text>
                            ) : null}
                          </View>
                          <View>
                            <Text style={styles.offerMeta}>
                              {p.at ? new Date(p.at).toLocaleString("en-ZA") : "—"}
                            </Text>
                            {p.admin_name ? (
                              <Text style={styles.offerMeta}>{p.admin_name}</Text>
                            ) : null}
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  {/* Dealer Offer History collapsible — reads
                      `selected.deal.dealer_offer_history` */}
                  {(() => {
                    const hist = ((selected as any)?.deal?.dealer_offer_history || []) as Array<{
                      price_zar: number;
                      at: string;
                      by_name?: string;
                    }>;
                    if (!Array.isArray(hist) || hist.length === 0) return null;
                    const sorted = hist.slice().sort((a, b) => (a.at < b.at ? 1 : -1));
                    return (
                      <View style={styles.analysisBox} testID="admin-dealer-offer-history">
                        <Text style={styles.boxTitle}>DEALER OFFER HISTORY</Text>
                        {sorted.map((h, idx) => (
                          <View key={`${h.at}-${idx}`} style={styles.offerRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.offerPrice}>
                                {fmtZar(h.price_zar)}
                                {idx === 0 ? (
                                  <Text style={styles.offerNote}>  · Current</Text>
                                ) : null}
                              </Text>
                              {h.by_name ? (
                                <Text style={styles.offerNote}>{h.by_name}</Text>
                              ) : null}
                            </View>
                            <Text style={styles.offerMeta}>
                              {h.at
                                ? new Date(h.at).toLocaleString("en-ZA")
                                : "—"}
                            </Text>
                          </View>
                        ))}
                      </View>
                    );
                  })()}

                  {/* Dealer Identity Compact — tiny avatar + name + role */}
                  {selected.dealer_name ? (
                    <View style={styles.subDealerIdCompact} testID="admin-dealer-id-compact">
                      <View style={styles.subDealerIdCompactAvatar}>
                        {selected.submitter_profile_pic ? (
                          <Image
                            source={{ uri: selected.submitter_profile_pic }}
                            style={{ width: 40, height: 40 }}
                          />
                        ) : (
                          <Ionicons name="person" size={18} color={colors.textDisabled} />
                        )}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.subDealerIdCompactName} numberOfLines={1}>
                          {selected.submitted_by_name || selected.dealer_name}
                        </Text>
                        <Text style={styles.subDealerIdCompactMeta} numberOfLines={1}>
                          {selected.company_name || "—"}
                        </Text>
                      </View>
                    </View>
                  ) : null}
                </View>
  );
}
