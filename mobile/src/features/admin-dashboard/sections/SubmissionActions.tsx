import { View, Text } from "react-native";
import { fmtZar, valuationSource } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { sastLocaleString } from "@/src/utils/sast";

/** The valuation (read-only) and price history on narrower screens. */
export function SubmissionActions({ screen }: { screen: WebAdminDashboardVM }) {
  const { styles, selected, isWideGrid } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <>
      {/* ================= MARKET VALUES (TU snapshot) ================= */}
              {/* Batch B.5: moved to the right rail on wide web.
                  On narrow web the right rail collapses and this card
                  is rendered at the end of the scroll by the fallback
                  render below. */}

              {/* ================= DEALER OFFER HISTORY ================= */}
              {/* Batch B.5: moved to the right rail on wide web. */}

              {/* ================= VALUATION (bottom) ================= */}
              {/* Read-only: a car is valued at its TransUnion trade value when it is submitted (#331). On wide web
                  it is in the sticky right rail instead. */}
              {!isWideGrid ? (
              <View style={styles.priceBox} testID="admin-valuation">
                <View style={styles.priceBoxHeader}>
                  <Text style={styles.boxTitle}>Valuation</Text>
                  {selected.price != null ? (
                    <Text style={styles.priceBadge}>{fmtZar(selected.price)}</Text>
                  ) : null}
                </View>
                <Text style={styles.priceNotesReadout}>{valuationSource(selected)}</Text>
              </View>
              ) : null}

              {/* ================= OFFER HISTORY ================= */}
              {!isWideGrid && selected.price_history && selected.price_history.length > 0 ? (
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
                          {p.at ? sastLocaleString(new Date(p.at), "en-ZA") : "—"}
                        </Text>
                        {p.admin_name ? (
                          <Text style={styles.offerMeta}>{p.admin_name}</Text>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
    </>
  );
}
