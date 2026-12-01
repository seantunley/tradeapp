import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, ScrollView, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import { type CockpitView } from "@/src/features/admin-dashboard/types";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Home view: headline figures and the dealer split. */
export function CockpitHome({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    setView,
    colors,
    todayLabel,
    exportCsv,
    incomingTotal,
    pricedCount,
    archivedCount,
    fmtZAR,
    mtd,
    loading,
    homeIncomingRows,
    homeStatusChip,
    setSelectedId,
    mtdLoading,
    loadMtd,
  } = screen;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.homeWrap}>
          {/* ---- Title bar row ---- */}
          <View style={styles.homeTitleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.homeTitle}>Admin cockpit</Text>
              <Text style={styles.homeSubtitle}>Your trade desk at a glance.</Text>
            </View>
            <View style={styles.homeTitleRight}>
              <Text testID="cockpit-home-date" style={styles.homeDateText}>{todayLabel}</Text>
              <TouchableOpacity testID="admin-export-csv" style={styles.homeGhostBtn} onPress={exportCsv}>
                <Ionicons name="download-outline" size={14} color={colors.text} />
                <Text style={styles.homeGhostBtnText}>Export CSV</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* ---- KPI strip (4 equal tiles) ---- */}
          <View style={styles.homeKpiStrip}>
            <View testID="cockpit-home-kpi-incoming" style={styles.homeKpiTile}>
              <View style={styles.homeKpiIconWrap}>
                <Ionicons name="document-text-outline" size={18} color={colors.text} />
              </View>
              <Text style={styles.homeKpiLabel}>INCOMING</Text>
              <Text style={styles.homeKpiValue}>{incomingTotal}</Text>
              <Text style={styles.homeKpiSub}>Awaiting pricing</Text>
            </View>
            <View testID="cockpit-home-kpi-priced" style={styles.homeKpiTile}>
              <View style={styles.homeKpiIconWrap}>
                <Ionicons name="pricetag-outline" size={18} color={colors.text} />
              </View>
              <Text style={styles.homeKpiLabel}>PRICED</Text>
              <Text style={styles.homeKpiValue}>{pricedCount}</Text>
              <Text style={styles.homeKpiSub}>Offers issued</Text>
            </View>
            <View testID="cockpit-home-kpi-archived" style={styles.homeKpiTile}>
              <View style={styles.homeKpiIconWrap}>
                <Ionicons name="archive-outline" size={18} color={colors.text} />
              </View>
              <Text style={styles.homeKpiLabel}>ARCHIVED</Text>
              <Text style={styles.homeKpiValue}>{archivedCount}</Text>
              <Text style={styles.homeKpiSub}>Closed submissions</Text>
            </View>
            <View testID="cockpit-home-kpi-mtd-billed" style={styles.homeKpiTile}>
              <View style={styles.homeKpiIconWrap}>
                <Ionicons name="card-outline" size={18} color={colors.text} />
              </View>
              <Text style={styles.homeKpiLabel}>MONTH TO DATE</Text>
              <Text style={styles.homeKpiValue}>{fmtZAR(mtd?.billing?.total_zar)}</Text>
              <Text style={styles.homeKpiSub}>Amount billed</Text>
            </View>
          </View>

          {/* ---- Quick access grid (7 tiles) ---- */}
          <View style={styles.homeSectionHead}>
            <Text style={styles.homeSectionTitle}>Quick access</Text>
          </View>
          <View style={styles.homeTilesGrid}>
            {([
              { key: "submissions", label: "Submissions", sub: "Review & price", icon: "document-text-outline" as const },
              { key: "dealers", label: "Dealers", sub: "Manage accounts", icon: "people-outline" as const },
              { key: "billing", label: "Billing", sub: "Invoices & credits", icon: "card-outline" as const },
              { key: "rewards", label: "Rewards", sub: "Points & vouchers", icon: "gift-outline" as const },
              { key: "ads", label: "Advertising", sub: "Home-page adverts", icon: "megaphone-outline" as const },
              { key: "catalogue", label: "Make catalogue", sub: "Makes & models", icon: "car-sport-outline" as const },
              { key: "partner-api", label: "Partner API", sub: "Integrations", icon: "git-network-outline" as const },
            ] as const).map((t) => (
              <TouchableOpacity
                key={t.key}
                testID={`cockpit-home-tile-${t.key}`}
                style={styles.homeQuickTile}
                onPress={() => setView(t.key as CockpitView)}
                activeOpacity={0.85}
              >
                <View style={styles.homeQuickIconWrap}>
                  <Ionicons name={t.icon} size={18} color={colors.text} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.homeQuickLabel}>{t.label}</Text>
                  <Text style={styles.homeQuickSub}>{t.sub}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              </TouchableOpacity>
            ))}
          </View>

          {/* ---- Bottom two-column row ---- */}
          <View style={styles.homeSplitRow}>
            {/* LEFT ~65%: Incoming submissions table */}
            <View style={styles.homeSplitLeft}>
              <View style={styles.homeCardHead}>
                <Text style={styles.homeCardTitle}>Incoming submissions</Text>
                <TouchableOpacity
                  testID="cockpit-home-view-all-subs"
                  style={styles.homeGhostBtn}
                  onPress={() => setView("submissions")}
                >
                  <Text style={styles.homeGhostBtnText}>View all {incomingTotal}</Text>
                  <Ionicons name="chevron-forward" size={14} color={colors.text} />
                </TouchableOpacity>
              </View>
              {loading ? (
                [0, 1, 2, 3].map((i) => (
                  <View key={`skel-${i}`} style={styles.homeRecentRow}>
                    <View style={[styles.homeRecentThumb, { opacity: 0.35 }]} />
                    <View style={{ flex: 1 }}>
                      <View style={[styles.homeSkelLine, { width: "60%" }]} />
                      <View style={[styles.homeSkelLine, { width: "40%", marginTop: 6 }]} />
                    </View>
                  </View>
                ))
              ) : homeIncomingRows.length === 0 ? (
                <View style={styles.homeEmptyBox}>
                  <Ionicons name="checkmark-done-outline" size={28} color={colors.textSecondary} />
                  <Text style={styles.homeEmptyText}>No incoming submissions</Text>
                </View>
              ) : (
                homeIncomingRows.map((s) => {
                  const chip = homeStatusChip(s);
                  const kmLabel = typeof s.mileage === "number" ? `${(s.mileage).toLocaleString("en-ZA")} km` : "";
                  const sub = [s.derivative_name, kmLabel].filter(Boolean).join(" · ");
                  const submitter = s.submitted_by_name || s.dealer_name || "—";
                  return (
                    <TouchableOpacity
                      key={s.id}
                      testID={`cockpit-home-recent-row-${s.id}`}
                      style={styles.homeRecentRow}
                      activeOpacity={0.85}
                      onPress={() => {
                        setView("submissions");
                        setSelectedId(s.id);
                      }}
                    >
                      <View style={styles.homeRecentThumb}>
                        {s.front_photo ? (
                          <Image source={{ uri: s.front_photo }} style={styles.homeRecentThumbImg} resizeMode="cover" />
                        ) : (
                          <Ionicons name="car-outline" size={20} color={colors.textDisabled} />
                        )}
                      </View>
                      <View style={styles.homeRecentMain}>
                        <Text style={styles.homeRecentTitle} numberOfLines={1}>
                          {s.year} {s.make_name} {s.model_name}
                        </Text>
                        {sub ? (
                          <Text style={styles.homeRecentSub} numberOfLines={1}>
                            {sub}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={styles.homeRecentSubmitter} numberOfLines={1}>
                        {submitter}
                      </Text>
                      <View style={[styles.homeStatusPill, { backgroundColor: chip.bg }]}>
                        <Ionicons name="time-outline" size={11} color={chip.fg} />
                        <Text style={[styles.homeStatusPillText, { color: chip.fg }]}>{chip.label}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
                    </TouchableOpacity>
                  );
                })
              )}
            </View>

            {/* RIGHT ~35%: Month to date card */}
            <View style={styles.homeSplitRight}>
              <View style={styles.homeCardHead}>
                <Text style={styles.homeCardTitle}>Month to date</Text>
                {mtdLoading ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Evaluations</Text>
                <Text style={styles.homeMtdKvValue}>{mtd?.evaluations?.priced_count ?? 0}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>VIN reports</Text>
                <Text style={styles.homeMtdKvValue}>{mtd?.reports?.count ?? 0}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Cars covered</Text>
                <Text style={styles.homeMtdKvValue}>{mtd?.covers?.count ?? 0}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Total cover value</Text>
                <Text style={styles.homeMtdKvValue}>{fmtZAR(mtd?.covers?.total_zar)}</Text>
              </View>
              <View style={styles.homeMtdDivider} />
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Valuations</Text>
                <Text style={styles.homeMtdKvValue}>{fmtZAR(mtd?.billing?.submission_amount_zar)}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>VIN reports</Text>
                <Text style={styles.homeMtdKvValue}>{fmtZAR(mtd?.billing?.report_amount_zar)}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Cover fees</Text>
                <Text style={styles.homeMtdKvValue}>{fmtZAR(mtd?.billing?.cover_fee_amount_zar)}</Text>
              </View>
              <View style={styles.homeMtdKv}>
                <Text style={styles.homeMtdKvLabel}>Advertising</Text>
                <Text style={styles.homeMtdKvValue}>{fmtZAR(mtd?.billing?.advertising_amount_zar)}</Text>
              </View>
              <TouchableOpacity
                testID="cockpit-home-mtd-open-billing"
                style={styles.homeMtdCta}
                onPress={() => setView("billing")}
              >
                <Ionicons name="card-outline" size={14} color={colors.onPrimary} />
                <Text style={styles.homeMtdCtaText}>Open billing</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* ---- Flatfile uploader footer (D3) ---- */}
          <View style={styles.homeFooterCard}>
            <View style={styles.homeFooterHead}>
              <Ionicons name="cloud-upload-outline" size={14} color={colors.textSecondary} />
              <Text style={styles.homeFooterTitle}>Vehicle Reference DB</Text>
            </View>
            <FlatfileUploader onDone={loadMtd} colors={colors} styles={styles} />
          </View>
        </ScrollView>
  );
}
