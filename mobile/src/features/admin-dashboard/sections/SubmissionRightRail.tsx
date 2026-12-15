import { View, Text } from "react-native";
import { Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import { fmtZar, valuationSource } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { sastLocaleString } from "@/src/utils/sast";
import { latestNoPrice } from "@/src/features/vehicle/tuAnswer";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** The admin TransUnion card's state and figures from the car's TransUnion fields (#1121). */
export function adminTuCard(sub: any) {
  const latest = latestNoPrice(sub);
  if (latest) {
    return { state: latest.kind, note: latest.note, previous: latest.previous, error: null,
      snapshot: { mmCode: latest.mmCode ?? sub?.mm_code ?? null, newListPriceZar: null, tradeZar: null, retailZar: null,
        fetchedAt: latest.at, resultCode: latest.resultCode } } as const;
  }
  const trade = num(sub?.tu_values_trade), retail = num(sub?.tu_values_retail), list = num(sub?.tu_values_list_price);
  return { state: trade !== null || retail !== null || list !== null ? "ok" : "idle", note: null, previous: null,
    error: null, snapshot: { mmCode: sub?.tu_values_mm_code ?? sub?.mm_code ?? null, newListPriceZar: list,
      tradeZar: trade, retailZar: retail, fetchedAt: sub?.tu_values_fetched_at ?? null } } as const;
}

/** Right rail on wide screens: the valuation first, then market values and the offer history. */
export function SubmissionRightRail({ screen, layout = "column" }: { screen: WebAdminDashboardVM; layout?: "column" | "row" }) {
  const { styles, selected } = screen;
  const { c } = useAdminUi();
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <View
      style={layout === "row" ? { flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start", width: "100%" } : styles.subDetailRightRail}
      testID="admin-sub-right-rail"
    >
                  <Card style={layout === "row" ? { flexGrow: 1, flexBasis: 320 } : undefined} title="Valuation" testID="admin-valuation">
                    <View style={{ gap: 6 }}>
                      {selected.price != null ? (
                        <Text style={{ color: c.text, fontSize: 30, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{formatRand(selected.price)}</Text>
                      ) : null}
                      <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19 }}>{valuationSource(selected)}</Text>
                    </View>
                  </Card>

                  <View style={layout === "row" ? { flexGrow: 1, flexBasis: 320 } : undefined}>
                  {/* TransUnion's own values (tu_values_*), as the dealer screens show them: never the market guide's
                      (market_values), which once showed here under TransUnion's name (#1121). */}
                  <TuValuesCard
                    testIdPrefix="admin-market-values"
                    vin={selected.vin}
                    licenseNumber={(selected as any).license_number}
                    onRefresh={() => { /* read-only admin surface */ }}
                    {...adminTuCard(selected)}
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
                              {p.at ? sastLocaleString(p.at, "en-ZA") : "—"}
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
                                ? sastLocaleString(h.at, "en-ZA")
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
