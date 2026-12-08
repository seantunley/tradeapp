import { modelLabel } from "@/src/utils/carName";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius } from "@/src/theme";
import { fmtZar } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { sastLocaleDateString, sastLocaleString } from "@/src/utils/sast";

/** Cover offers received and the current price decision. */
export function SubmissionCoversAndPricing({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    selected,
    coverOffers,
  } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <>
      {/* ================= COVER OFFERS RECEIVED ================= */}
              {coverOffers.length > 0 ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>COVER OFFERS RECEIVED · {coverOffers.length}</Text>
                  <Text style={[styles.offerNote, { marginBottom: spacing.sm }]}>
                    Binding Cover from Registered Dealer · subject to physical inspection.
                  </Text>
                  {coverOffers.map((c) => {
                    const phoneDigits = (c.agent_phone || "").replace(/[^0-9]/g, "");
                    const waNumber = phoneDigits.startsWith("27")
                      ? phoneDigits
                      : phoneDigits.startsWith("0")
                        ? "27" + phoneDigits.slice(1)
                        : phoneDigits;
                    const waMessage = encodeURIComponent(
                      `Hi ${c.agent_name || "there"}, regarding your cover of R${c.price_zar.toLocaleString()} on ${selected?.reference || "our vehicle"} (${[selected?.make_name, selected?.derivative_name || modelLabel(selected?.model_name)].filter(Boolean).join(" ")}).`
                    );
                    const waUrl = waNumber ? `https://wa.me/${waNumber}?text=${waMessage}` : null;
                    return (
                      <View key={c.id} style={styles.offerRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.offerPrice}>{fmtZar(c.price_zar)}</Text>
                          <Text style={styles.offerNote}>
                            {c.agent_name || "Pricing agent"}
                            {c.agent_dealership_name ? ` · ${c.agent_dealership_name}` : ""}
                          </Text>
                          {c.note ? (
                            <Text style={styles.offerNote}>{c.note}</Text>
                          ) : null}
                        </View>
                        <View style={{ alignItems: "flex-end", gap: 6 }}>
                          <Text style={styles.offerMeta}>
                            {sastLocaleString(new Date(c.created_at), "en-ZA")}
                          </Text>
                          {waUrl ? (
                            <TouchableOpacity
                              testID={`admin-cover-whatsapp-${c.id}`}
                              onPress={() => {
                                if (typeof window !== "undefined") {
                                  window.open(waUrl, "_blank");
                                }
                              }}
                              style={{
                                flexDirection: "row", alignItems: "center", gap: 6,
                                backgroundColor: "#25D366",
                                paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm,
                              }}
                            >
                              <Ionicons name="logo-whatsapp" size={14} color="#fff" />
                              <Text style={{ color: "#fff", fontSize: 11, fontWeight: "800" }}>
                                WhatsApp
                              </Text>
                            </TouchableOpacity>
                          ) : c.agent_phone ? (
                            <Text style={styles.offerMeta}>{c.agent_phone}</Text>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                  {/* Legal / trust disclaimer — same wording as the
                      dealer-facing card in vehicle/[id].tsx so admins
                      see the exact same message that dealers see. */}
                  <View
                    testID="admin-cover-offers-disclaimer"
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 8,
                      marginTop: spacing.sm,
                      padding: spacing.sm + 2,
                      borderRadius: radius.md,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.paper,
                    }}
                  >
                    <Ionicons
                      name="information-circle"
                      size={14}
                      color={colors.textSecondary}
                      style={{ marginTop: 1 }}
                    />
                    <Text
                      style={{
                        flex: 1,
                        color: colors.textSecondary,
                        fontSize: 11,
                        lineHeight: 16,
                        fontStyle: "italic",
                      }}
                    >
                      All Cover Prices are subject to a physical inspection of the vehicle to ensure the vehicle is as per the valuation — please always confirm the cover with the dealer prior to going ahead with the deal.
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* ============ DEAL TRACKING (admin read-only) ============ */}
              {selected.status !== "pending" ? (
                (() => {
                  const d = selected.deal || {};
                  const doneVal = d.done;
                  let outcome: "pending" | "deal_done" | "no_deal" = "pending";
                  if (doneVal === true) outcome = "deal_done";
                  else if (doneVal === false) outcome = "no_deal";
                  const outcomeLabel =
                    outcome === "deal_done"
                      ? "Deal done"
                      : outcome === "no_deal"
                        ? "No deal"
                        : "Outcome pending";
                  const outcomePillStyle =
                    outcome === "deal_done"
                      ? { backgroundColor: colors.ok }
                      : outcome === "no_deal"
                        ? { backgroundColor: colors.textSecondary }
                        : { backgroundColor: colors.warn };
                  const outcomeIcon: "checkmark-circle" | "close-circle" | "hourglass-outline" =
                    outcome === "deal_done"
                      ? "checkmark-circle"
                      : outcome === "no_deal"
                        ? "close-circle"
                        : "hourglass-outline";
                  return (
                    <View style={styles.analysisBox} testID="admin-deal-tracking">
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
                        <Ionicons name="briefcase-outline" size={14} color={colors.text} />
                        <Text style={styles.boxTitle}>Deal tracking</Text>
                        <View style={{ flex: 1 }} />
                        <View style={styles.dealReadPill}>
                          <Ionicons name="lock-closed" size={10} color={colors.textSecondary} />
                          <Text style={styles.dealReadPillText}>Admin view</Text>
                        </View>
                      </View>
                      <View style={[styles.dealAdminOutcome, outcomePillStyle]}>
                        <Ionicons name={outcomeIcon} size={13} color="#fff" />
                        <Text style={styles.dealAdminOutcomeText}>{outcomeLabel}</Text>
                      </View>
                      {doneVal === true ? (
                        <>
                          <View style={styles.dealAdminRow}>
                            <Text style={styles.dealAdminLbl}>Purchase price</Text>
                            <Text style={styles.dealAdminVal}>{fmtZar(d.purchase_price_zar || 0)}</Text>
                          </View>
                          {d.purchased_at ? (
                            <Text style={styles.dealAdminMeta}>
                              Bought on {sastLocaleDateString(new Date(d.purchased_at), "en-ZA")}
                            </Text>
                          ) : null}
                          <View style={styles.dealAdminRow}>
                            <Text style={styles.dealAdminLbl}>Have they sold the car?</Text>
                            <Text style={styles.dealAdminVal}>
                              {d.sold === true ? "Yes" : d.sold === false ? "Not yet" : "—"}
                            </Text>
                          </View>
                          {d.sold === true ? (
                            <>
                              <View style={styles.dealAdminRow}>
                                <Text style={styles.dealAdminLbl}>Reconditioning</Text>
                                <Text style={styles.dealAdminVal}>{fmtZar(d.recon_cost_zar || 0)}</Text>
                              </View>
                              <View style={styles.dealAdminRow}>
                                <Text style={styles.dealAdminLbl}>Sale price</Text>
                                <Text style={styles.dealAdminVal}>{fmtZar(d.sale_price_zar || 0)}</Text>
                              </View>
                              {d.sold_at ? (
                                <Text style={styles.dealAdminMeta}>
                                  Sold on {sastLocaleDateString(new Date(d.sold_at), "en-ZA")}
                                </Text>
                              ) : null}
                            </>
                          ) : null}
                        </>
                      ) : outcome === "pending" ? (
                        <Text style={styles.dealAdminMeta}>
                          Dealer hasn&apos;t confirmed whether the deal was done yet.
                        </Text>
                      ) : null}
                      {selected.deal_profit && selected.deal_profit.profit_zar != null ? (
                        <View
                          style={[
                            styles.dealAdminPnl,
                            selected.deal_profit.profit_zar >= 0
                              ? { borderColor: colors.ok, backgroundColor: colors.okBg }
                              : { borderColor: colors.danger, backgroundColor: colors.dangerBg },
                          ]}
                        >
                          <Text style={styles.dealAdminPnlLbl}>
                            {selected.deal_profit.profit_zar >= 0 ? "Gross profit" : "LOSS"}
                          </Text>
                          <Text
                            style={[
                              styles.dealAdminPnlVal,
                              { color: selected.deal_profit.profit_zar >= 0 ? colors.ok : colors.danger },
                            ]}
                          >
                            {fmtZar(selected.deal_profit.profit_zar)}
                            {selected.deal_profit.margin_pct != null ? (
                              <Text style={styles.dealAdminPnlMargin}>
                                {"  ·  "}{selected.deal_profit.margin_pct}% margin
                              </Text>
                            ) : null}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  );
                })()
              ) : null}
    </>
  );
}
