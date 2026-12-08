import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import ComparableListingsCard from "@/src/components/ComparableListingsCard";
import WeBuyCarsListingsCard from "@/src/components/WeBuyCarsListingsCard";
import { fmtZar, formatReportName } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { Button } from "@/src/features/admin-shell/ui";
import { sastLocaleString } from "@/src/utils/sast";

/** BMW spec, ordered reports, Kredo history and the licence disc. */
export function SubmissionVendorReports({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    selected,
  } = screen;
  const { opening, open } = useAdminPdfOpener(selected?.id);  // a delivered report's PDF, as the dealer opens it (#487)
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <>
      {/* ================= MARKET VALUES (Kredo) ================= */}
              {/* Locked-at-valuation Kredo snapshot moved to the very
                  bottom of the detail scroll — see the MARKET VALUES
                  block near the OFFER HISTORY / </ScrollView>. */}

              {/* ================= COMPARE LIVE LISTINGS ================= */}
              {/* Deep-links into AutoTrader + WeBuyCars search results
                  pre-filtered to comparable stock. Non-scraping — just
                  hands off to the live sites. Same component the mobile
                  vehicle detail uses, so behaviour stays in lock-step. */}
              <View style={styles.analysisBox} testID="admin-compare-listings">
                <Text style={styles.boxTitle}>Compare live listings</Text>
                <ComparableListingsCard
                  make={selected.make_name}
                  model={selected.model_name}
                  derivative={selected.derivative_name}
                  fuelType={selected.fuel_type}
                  transmission={selected.transmission}
                  year={selected.year_of_production ?? selected.year}
                  yearFrom={selected.variant_manufacture_range?.min ?? null}
                  yearTo={selected.variant_manufacture_range?.max ?? null}
                />
                <WeBuyCarsListingsCard
                  make={selected.make_name}
                  model={selected.model_name}
                  derivative={selected.derivative_name}
                  fuelType={selected.fuel_type}
                  transmission={selected.transmission}
                  year={selected.year_of_production ?? selected.year}
                  yearFrom={selected.variant_manufacture_range?.min ?? null}
                  yearTo={selected.variant_manufacture_range?.max ?? null}
                />
                <View style={styles.adminCompareAdvisory}>
                  <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
                  <Text style={styles.adminCompareAdvisoryText}>
                    <Text style={{ fontWeight: "700", color: colors.text }}>AutoTrader</Text> shows
                    listings from reputable dealers (3★+) — typically reconditioned and warrantied,
                    so treat them as the retail ceiling.{"  "}
                    <Text style={{ fontWeight: "700", color: colors.text }}>WeBuyCars</Text> shows
                    stock in mixed condition and NOT reconditioned — closer to trade / wholesale,
                    but condition varies listing-to-listing. Go through the listings carefully
                    before drawing a conclusion.
                  </Text>
                </View>
              </View>

              {/* ================= FACTORY FITTED VEHICLE OPTIONS (Bimmervin) ================= */}
              {/* Read-only mirror of the mobile "Factory Fitted Vehicle
                  Options" card. Fetching stays on mobile — the web
                  cockpit just displays the cached snapshot. */}
              {selected.bimmer_spec?.status === "ok" ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>Factory fitted vehicle options</Text>
                  <Text style={styles.bimmerWebSubHeader}>Against supplied VIN</Text>
                  {Array.isArray(selected.bimmer_spec.options) && selected.bimmer_spec.options.length > 0 ? (
                    <View style={styles.bimmerOptionsWebList}>
                      {selected.bimmer_spec.options.map((o) => (
                        <View
                          key={`${o.kind}-${o.code}`}
                          style={o.description ? styles.bimmerOptionWebRow : styles.bimmerOptionWebRowBare}
                        >
                          <View style={styles.bimmerOptionWebKindBadge}>
                            <Text style={styles.bimmerOptionWebKindText}>{o.kind}</Text>
                          </View>
                          <Text style={styles.bimmerOptionWebCodeStrong}>{o.code}</Text>
                          {o.description ? (
                            <Text style={styles.bimmerOptionWebDesc} numberOfLines={2}>
                              {o.description}
                            </Text>
                          ) : (
                            <Text style={styles.bimmerOptionWebDescMuted}>—</Text>
                          )}
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text style={styles.analysisEmpty}>No factory options returned for this VIN.</Text>
                  )}
                </View>
              ) : selected.bimmer_spec?.status === "error" ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>Factory fitted vehicle options</Text>
                  <Text style={styles.analysisEmpty}>
                    Could not fetch factory options: {selected.bimmer_spec.error || "Bimmervin lookup failed."}
                  </Text>
                </View>
              ) : null}

              {/* ================= VIN-LINKED REPORTS ================= */}
              {/* Read-only list of every VIN-report order placed against
                  this submission — matches the mobile "Order a VIN-Linked
                  Report" section. Ordering UI stays on mobile for now. */}
              {selected.report_orders && selected.report_orders.length > 0 ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>VIN-linked reports</Text>
                  {selected.report_orders.map((r) => (
                    <View key={r.id} style={styles.reportRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.reportName}>{r.name || formatReportName(r.type)}</Text>
                        <Text style={styles.reportMeta}>
                          {r.ordered_at ? `Ordered ${sastLocaleString(new Date(r.ordered_at), "en-ZA")}` : ""}
                          {r.cost_zar != null ? `  ·  ${fmtZar(r.cost_zar)}` : ""}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.reportStatusPill,
                          r.status === "completed" && { backgroundColor: colors.success + "22", borderColor: colors.success },
                          r.status === "failed" && { backgroundColor: colors.danger + "22", borderColor: colors.danger },
                        ]}
                      >
                        <Text style={styles.reportStatusText}>{(r.status || "pending").toUpperCase()}</Text>
                      </View>
                      {r.status === "delivered" && r.type ? (
                        <View style={{ marginLeft: 8 }}>
                          <Button label="Open" size="small" testID={`admin-report-open-${r.type}`}
                            loading={opening === r.type} disabled={!!opening}
                            onPress={() => open(r.type, `/api/submissions/${encodeURIComponent(selected.id)}/reports/${encodeURIComponent(r.type)}.pdf?t=${Date.now()}`,
                              `Couldn't open ${r.name || formatReportName(r.type)}`)} />
                        </View>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : null}

              {/* ================= ACCIDENT / CLAIM HISTORY (Kredo VIN) ================= */}
              {selected.kredo_vin_history?.status === "ok" ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>Accident / claim history</Text>
                  <Text style={styles.summary}>
                    {(() => {
                      const claims = (selected.kredo_vin_history?.data as any)?.["claim-history"];
                      if (Array.isArray(claims) && claims.length > 0) {
                        return `${claims.length} claim record${claims.length === 1 ? "" : "s"} on file (Kredo).`;
                      }
                      return "No claim history recorded against this VIN (Kredo).";
                    })()}
                  </Text>
                  {selected.kredo_vin_history?.fetched_at ? (
                    <Text style={styles.disclaimer}>
                      Fetched {sastLocaleString(new Date(selected.kredo_vin_history.fetched_at), "en-ZA")}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {/* ================= LICENSE DISK DATA ================= */}
              {/* Decoded into labelled rows (matches mobile). If the raw
                  string can't be decoded we fall back to a monospace dump
                  so nothing is lost. */}
              {selected.license_disk_data ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>Licence disc data</Text>
                  {(() => {
                    const info = decodeLicenseDisk(selected.license_disk_data!);
                    const rows: [string, string | undefined][] = [
                      ["Licence No", info.licenseNumber],
                      ["Register No", info.registerNumber],
                      ["Make", info.make],
                      ["Model", info.model],
                      ["Colour", info.colour],
                      ["Description", info.description],
                      ["VIN", info.vin],
                      ["Engine No", info.engineNo],
                      ["Date of Test", info.dateOfTest],
                      ["Expires", info.expiryDate],
                      ["Disc No", info.discNumber],
                    ];
                    const visible = rows.filter(([, v]) => !!v);
                    if (visible.length === 0) {
                      return (
                        <Text style={styles.diskData} selectable>
                          {selected.license_disk_data}
                        </Text>
                      );
                    }
                    // Aug 2026: removed the "1-Owner from new" /
                    // "Owned approx. X" derived ownership badge —
                    // the blank-Date-of-Test heuristic wasn't a
                    // reliable proxy for single ownership.
                    return (
                      <View style={{ marginTop: spacing.sm }}>
                        {visible.map(([label, value]) => (
                          <View key={label} style={styles.diskDecodedRow}>
                            <Text style={styles.diskDecodedLabel}>{label}</Text>
                            <Text style={styles.diskDecodedValue} selectable>
                              {value}
                            </Text>
                          </View>
                        ))}
                      </View>
                    );
                  })()}
                </View>
              ) : null}
    </>
  );
}
