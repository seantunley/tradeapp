import { View, Text, TextInput } from "react-native";
import Pencil from "lucide-react-native/icons/pencil";
import Send from "lucide-react-native/icons/send";
import { Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import { formatMoneyInput } from "@/src/utils/format";
import { fmtZar } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Right rail on wide screens: your offer first, then market values and the offer history. */
export function SubmissionRightRail({ screen, layout = "column" }: { screen: WebAdminDashboardVM; layout?: "column" | "row" }) {
  const {
    styles,
    selected,
    openPriceUpdate,
    priceInput,
    setPriceInput,
    priceSubmitting,
    handlePrice,
    notesInput,
    setNotesInput,
  } = screen;
  const { c } = useAdminUi();
  if (!selected) return null; // rendered only once a submission is selected
  const priced = selected.status === "priced" && selected.price != null;
  return (
    <View
      style={layout === "row" ? { flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start", width: "100%" } : styles.subDetailRightRail}
      testID="admin-sub-right-rail"
    >
                  <Card style={layout === "row" ? { flexGrow: 1, flexBasis: 320 } : undefined} title="Your offer" testID="admin-price-offer" description={priced ? undefined : "The dealer sees this price and your note straight away."}>
                    {priced ? (
                      <View style={{ gap: 12 }}>
                        <Text style={{ color: c.text, fontSize: 30, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{formatRand(selected.price)}</Text>
                        {selected.price_notes ? (
                          <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19 }} numberOfLines={4}>
                            {selected.price_notes}
                          </Text>
                        ) : null}
                        <Button testID="admin-open-price-update" icon={Pencil} label="Change price" onPress={openPriceUpdate} />
                        <Text style={{ color: c.textSecondary, fontSize: 12, lineHeight: 17 }}>You will be asked for a reason; it is kept in the offer history.</Text>
                      </View>
                    ) : (
                      <View style={{ gap: 10 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", height: 48, borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg, paddingHorizontal: 12, gap: 6 }}>
                          <Text style={{ color: c.textSecondary, fontSize: 20, fontWeight: "600" }}>R</Text>
                          <TextInput
                            testID="admin-price-input"
                            accessibilityLabel="Offer price in rand"
                            style={{ flex: 1, color: c.text, fontSize: 22, fontWeight: "700", outlineStyle: "none" } as never}
                            value={priceInput}
                            onChangeText={(v) => setPriceInput(formatMoneyInput(v))}
                            placeholder="0"
                            placeholderTextColor={c.textDisabled}
                            keyboardType="numeric"
                          />
                        </View>
                        <TextInput
                          testID="admin-notes-input"
                          accessibilityLabel="Note for the dealer"
                          style={{ minHeight: 72, borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg, padding: 12, color: c.text, fontSize: 14, textAlignVertical: "top", outlineStyle: "none" } as never}
                          value={notesInput}
                          onChangeText={setNotesInput}
                          placeholder="Note for the dealer (optional)"
                          placeholderTextColor={c.textDisabled}
                          multiline
                        />
                        <Button testID="admin-send-offer-button" icon={Send} label="Send offer" variant="primary" loading={priceSubmitting} onPress={handlePrice} />
                      </View>
                    )}
                  </Card>

                  <View style={layout === "row" ? { flexGrow: 1, flexBasis: 320 } : undefined}>
                  {/* TU Values */}
                  <TuValuesCard
                    testIdPrefix="admin-market-values"
                    vin={selected.vin}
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
                        selected?.tu_values_mm_code ??
                        selected?.mm_code ??
                        null,
                      newListPriceZar: selected.market_values?.new_list_price_zar ?? null,
                      tradeZar: selected.market_values?.trade_price_zar ?? null,
                      retailZar: selected.market_values?.retail_price_zar ?? null,
                      fetchedAt: selected.market_values?.fetched_at ?? null,
                    }}
                  />
                  </View>

                  {/* Offer History (TradeAPP audit trail) */}
                  {selected.price_history && selected.price_history.length > 0 ? (
                    <View style={styles.analysisBox}>
                      <Text style={styles.boxTitle}>Offer history</Text>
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
                        <Text style={styles.boxTitle}>Dealer offer history</Text>
                        {sorted.map((h, idx) => (
                          <View key={`${h.at}-${idx}`} style={styles.offerRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.offerPrice}>
                                {fmtZar(h.price_zar)}
                                {idx === 0 ? (
                                  <Text style={styles.offerNote}>  (current)</Text>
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

                </View>
  );
}
