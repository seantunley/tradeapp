// -----------------------------------------------------------------------------
// AdminPublicLeadsScreen — admin cockpit tab for the Public Valuation Portal.
//
// Three buckets across a tabbed header: Pending → Priced → Delivered.
// Selecting a lead opens a detail pane with photos + a two-stage action flow:
//   1. If pending: inline "Price this lead" (amount + notes) → POST /price
//   2. If priced (not delivered): "Deliver" modal — editable WhatsApp text
//      (with {{pdf_url}} substitution), editable email subject/body, per-
//      channel toggles → POST /deliver → opens a new tab to wa.me and the
//      tokenised PDF URL, and records delivery via Resend.
//
// Endpoints:
//   GET  /api/admin/public-submissions?bucket=pending|priced|delivered
//   GET  /api/admin/public-submissions/{id}
//   POST /api/admin/public-submissions/{id}/price   {price, price_notes}
//   POST /api/admin/public-submissions/{id}/deliver {whatsapp_message, email_subject, email_body, channels}
// -----------------------------------------------------------------------------
import { formatZAR } from "@/src/utils/format";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Image,
  TextInput,
  ActivityIndicator,
  Modal,
  Pressable,
  useWindowDimensions,
  Platform,
  Linking,
  Alert,
} from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { type Bucket, type PublicSubmission, fmtZAR, fmtDateTime, fmtDate, fmtKm, parseIntSafe, defaultWaTemplate, defaultEmailSubject, defaultEmailBody } from "@/src/features/public-leads/model";
import { makeStyles } from "@/src/features/public-leads/styles";
import { StatusBadge, SectionTitle, KV, KredoBox, ChannelToggle } from "@/src/features/public-leads/parts";

// -----------------------------------------------------------------------------
// Screen
// -----------------------------------------------------------------------------
export default function AdminPublicLeadsScreen() {
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const isWide = width >= 900;

  const [bucket, setBucket] = useState<Bucket>("pending");
  const [rows, setRows] = useState<PublicSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<PublicSubmission | null>(null);
  const [selectedLoading, setSelectedLoading] = useState(false);

  const [priceInput, setPriceInput] = useState("");
  const [priceNotes, setPriceNotes] = useState("");
  const [pricing, setPricing] = useState(false);

  const [deliverOpen, setDeliverOpen] = useState(false);
  const [waMsg, setWaMsg] = useState("");
  const [emSubject, setEmSubject] = useState("");
  const [emBody, setEmBody] = useState("");
  const [waOn, setWaOn] = useState(true);
  const [emOn, setEmOn] = useState(true);
  const [delivering, setDelivering] = useState(false);

  const [photoZoom, setPhotoZoom] = useState<string | null>(null);
  const [waFallbackUrl, setWaFallbackUrl] = useState<string | null>(null);

  // Kredo market values
  const [kredoLoading, setKredoLoading] = useState(false);

  const fetchKredoValues = async () => {
    if (!selected || kredoLoading) return;
    setKredoLoading(true);
    try {
      const res = await apiFetch(`/api/admin/public-submissions/${selected.id}/market-values`, {
        method: "POST",
      });
      if (res?.market_values) {
        setSelected({ ...selected, market_values: res.market_values } as any);
      }
    } catch (e: any) {
      Alert.alert("Kredo lookup failed", e?.message || "Please try again in a moment.");
    } finally {
      setKredoLoading(false);
    }
  };

  // ---------- data ----------
  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/admin/public-submissions?bucket=${bucket}`);
      setRows(res.submissions || []);
    } catch (e: any) {
      Alert.alert("Load failed", e?.message || "Could not load public leads.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [bucket]);

  const loadSelected = useCallback(async () => {
    if (!selectedId) return;
    setSelectedLoading(true);
    try {
      const res = await apiFetch(`/api/admin/public-submissions/${selectedId}`);
      setSelected(res.submission);
      setPriceInput(res.submission?.price ? String(res.submission.price) : "");
      setPriceNotes(res.submission?.price_notes || "");
    } catch (e: any) {
      Alert.alert("Load failed", e?.message || "Could not load lead.");
      setSelected(null);
    } finally {
      setSelectedLoading(false);
    }
  }, [selectedId]);

  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { loadSelected(); }, [loadSelected]);

  // ---------- actions ----------

  // Soft-delete a Pending or Priced lead. Delivered leads are guarded
  // server-side (409) so this button is also hidden in the UI for that
  // silo. Uses a native confirm dialog on web (Alert.alert on web only
  // renders a button-less banner) and Alert.alert on native.
  const confirmDelete = useCallback(async (row: PublicSubmission) => {
    const label = `${row.reference} — ${row.vehicle.year} ${row.vehicle.make} ${row.vehicle.model}`;
    const proceed = await new Promise<boolean>((resolve) => {
      if (Platform.OS === "web") {
        const w = (globalThis as any).window;
        resolve(w && typeof w.confirm === "function" ? w.confirm(`Delete this lead?\n\n${label}\n\nThe lead will move to the Deleted silo. Delivered leads can never be deleted.`) : true);
      } else {
        Alert.alert(
          "Delete this lead?",
          `${label}\n\nIt will move to the Deleted silo. Delivered leads can never be deleted.`,
          [
            { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
            { text: "Delete", style: "destructive", onPress: () => resolve(true) },
          ],
        );
      }
    });
    if (!proceed) return;
    try {
      await apiFetch(`/api/admin/public-submissions/${row.id}`, { method: "DELETE" });
      // If the currently-selected lead was the one we deleted, clear
      // the detail pane so it doesn't show a "ghost" state.
      if (selectedId === row.id) {
        setSelectedId(null);
        setSelected(null);
      }
      await loadList();
    } catch (e: any) {
      Alert.alert("Delete failed", e?.message || "Could not delete lead.");
    }
  }, [selectedId, loadList]);

  // Restore a soft-deleted lead back to its previous silo (Pending or
  // Priced, depending on where it was before deletion — the server
  // preserves `price` / `priced_at` across deletions).
  const restoreLead = useCallback(async (row: PublicSubmission) => {
    try {
      await apiFetch(`/api/admin/public-submissions/${row.id}/restore`, { method: "POST" });
      if (selectedId === row.id) {
        setSelectedId(null);
        setSelected(null);
      }
      await loadList();
    } catch (e: any) {
      Alert.alert("Restore failed", e?.message || "Could not restore lead.");
    }
  }, [selectedId, loadList]);

  const handlePrice = async () => {
    if (!selected) return;
    const p = parseIntSafe(priceInput);
    if (!(p > 0 && p <= 100_000_000)) {
      Alert.alert("Invalid price", "Please enter a valid amount in Rand (e.g. 285000).");
      return;
    }
    setPricing(true);
    try {
      await apiFetch(`/api/admin/public-submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({ price: p, price_notes: priceNotes || null }),
      });
      Alert.alert("Priced", `${selected.reference} is now ready to deliver.`);
      await loadSelected();
      await loadList();
    } catch (e: any) {
      Alert.alert("Failed", e?.message || "Could not save price.");
    } finally {
      setPricing(false);
    }
  };

  const openDeliver = () => {
    if (!selected) return;
    setWaMsg(selected.last_whatsapp_message || defaultWaTemplate(selected));
    setEmSubject(selected.last_email_subject || defaultEmailSubject(selected));
    setEmBody(selected.last_email_body || defaultEmailBody(selected));
    setWaOn(true);
    setEmOn(true);
    setDeliverOpen(true);
  };

  const handleDeliver = async () => {
    if (!selected) return;
    if (!waOn && !emOn) {
      Alert.alert("Choose a channel", "Please enable at least one delivery channel.");
      return;
    }
    if (waOn && !waMsg.includes("{{pdf_url}}")) {
      Alert.alert(
        "Missing link placeholder",
        "The WhatsApp message must contain {{pdf_url}} so the tokenised PDF link can be inserted.",
      );
      return;
    }
    // ---- Popup-blocker workaround ----
    // Browsers only allow `window.open(...)` when it's the direct
    // synchronous result of a user gesture. Because we `await` the
    // deliver call before calling wa.me, Safari (and most modern
    // browsers) will silently block a fresh window.open() from an
    // async callback. So pre-open a blank tab synchronously here and
    // fill in the URL once we have it.
    let waTab: Window | null = null;
    if (Platform.OS === "web" && waOn) {
      try { waTab = window.open("about:blank", "_blank"); } catch { waTab = null; }
    }

    setDelivering(true);
    try {
      const channels: string[] = [];
      if (waOn) channels.push("whatsapp");
      if (emOn) channels.push("email");
      const res = await apiFetch(`/api/admin/public-submissions/${selected.id}/deliver`, {
        method: "POST",
        body: JSON.stringify({
          whatsapp_message: waMsg,
          email_subject: emSubject,
          email_body: emBody,
          channels,
        }),
      });
      // Redirect the pre-opened tab (or fall back to a manual link).
      let waUrl: string | null = null;
      if (waOn && res?.wa_number && res?.whatsapp_message) {
        waUrl = `https://wa.me/${res.wa_number}?text=${encodeURIComponent(res.whatsapp_message)}`;
        if (Platform.OS === "web") {
          if (waTab && !waTab.closed) {
            try { waTab.location.href = waUrl; } catch { /* cross-origin, ignore */ }
          } else {
            // Popup was blocked — try one more direct open, then show
            // the manual fallback modal below if that also fails.
            try {
              const late = window.open(waUrl, "_blank");
              if (!late) throw new Error("blocked");
            } catch {
              // Store the URL so we render a "Tap to open WhatsApp"
              // fallback link the admin can click manually.
              setWaFallbackUrl(waUrl);
            }
          }
        } else {
          Linking.openURL(waUrl).catch(() => {});
        }
      } else if (waOn && waTab) {
        try { waTab.close(); } catch (e) { console.warn("Ignored error:", e); }
      }

      setDeliverOpen(false);
      await loadSelected();
      await loadList();

      // Success feedback — with a manual link if we couldn't open the tab.
      if (waOn && Platform.OS === "web" && !waTab && waUrl) {
        // Fallback banner already set above; no alert.
      } else {
        Alert.alert(
          "Delivered",
          `${selected.reference} has been marked as delivered.`,
        );
      }
    } catch (e: any) {
      // Close the blank pre-opened tab so we don't leave the admin with
      // an empty tab if delivery fails.
      try { waTab?.close(); } catch (e) { console.warn("Ignored error:", e); }
      Alert.alert("Failed", e?.message || "Could not deliver valuation.");
    } finally {
      setDelivering(false);
    }
  };

  // ---------- render ----------
  const bucketCounts = useMemo(() => rows.length, [rows]);

  return (
    <View style={styles.root}>
      {/* Sticky header with bucket tabs */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Ionicons name="people-circle-outline" size={22} color={colors.text} />
          <Text style={styles.headerTitle}>Public Leads</Text>
          <View style={styles.chip}>
            <Text style={styles.chipText}>{bucketCounts}</Text>
          </View>
        </View>
        <View style={styles.tabsRow}>
          {(["pending", "priced", "delivered", "deleted"] as Bucket[]).map((b) => (
            <TouchableOpacity
              key={b}
              testID={`public-leads-tab-${b}`}
              style={[styles.tab, bucket === b && styles.tabOn]}
              onPress={() => { setBucket(b); setSelectedId(null); setSelected(null); }}
            >
              <Text style={[styles.tabText, bucket === b && styles.tabTextOn]}>
                {b.charAt(0).toUpperCase() + b.slice(1)}
              </Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity onPress={loadList} style={styles.refreshBtn} accessibilityRole="button" accessibilityLabel="Refresh">
            <Ionicons name="refresh" size={16} color={colors.text} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Body: split-pane on wide, stacked on narrow */}
      <View style={[styles.body, !isWide && { flexDirection: "column" }]}>
        {/* Left — list */}
        <View style={[styles.leftPane, !isWide && { width: "100%", maxHeight: selected ? 220 : undefined }]}>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.dim}>Loading leads…</Text>
            </View>
          ) : rows.length === 0 ? (
            <View style={styles.center}>
              <Ionicons name="mail-open-outline" size={44} color={colors.textDisabled} />
              <Text style={styles.dim}>No {bucket} leads.</Text>
              <Text style={styles.dimSmall}>Public submissions arrive at /get-valuation.</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ padding: spacing.sm }}>
              {rows.map((r) => (
                <View key={r.id} style={styles.rowWrap}>
                  <TouchableOpacity
                    testID={`public-lead-row-${r.reference}`}
                    style={[styles.row, selectedId === r.id && styles.rowActive]}
                    onPress={() => setSelectedId(r.id)}
                    activeOpacity={0.85}
                  >
                    <View style={styles.rowHead}>
                      <Text style={styles.rowRef}>{r.reference}</Text>
                      <Text style={styles.rowDate}>
                        {bucket === "deleted" && r.deleted_at
                          ? `Deleted ${fmtDate(r.deleted_at)}`
                          : fmtDate(r.created_at)}
                      </Text>
                    </View>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {r.vehicle.year} {r.vehicle.make} {r.vehicle.model}
                      {r.vehicle.derivative ? ` ${r.vehicle.derivative}` : ""}
                    </Text>
                    <View style={styles.rowMetaRow}>
                      <Text style={styles.rowMeta}>{fmtKm(r.vehicle.mileage)}</Text>
                      <Text style={styles.rowMeta}>•</Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>{r.seller.full_name}</Text>
                    </View>
                    {r.status === "priced" ? (
                      <View style={styles.rowPrice}>
                        <Text style={styles.rowPriceText}>{fmtZAR(r.price)}</Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                  {/* Row action rail — a small trash / restore button
                      lives on top of the row so it's reachable without
                      opening the detail pane. Delivered leads never
                      show this rail (they're protected server-side). */}
                  {bucket === "pending" || bucket === "priced" ? (
                    <TouchableOpacity
                      testID={`public-lead-delete-${r.reference}`}
                      style={styles.rowAction}
                      onPress={() => confirmDelete(r)}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${r.reference}`}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  ) : null}
                  {bucket === "deleted" ? (
                    <TouchableOpacity
                      testID={`public-lead-restore-${r.reference}`}
                      style={styles.rowAction}
                      onPress={() => restoreLead(r)}
                      accessibilityRole="button"
                      accessibilityLabel={`Restore ${r.reference}`}
                    >
                      <Ionicons name="refresh" size={16} color={colors.primary} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
            </ScrollView>
          )}
        </View>

        {/* Right — detail */}
        <View style={styles.rightPane}>
          {selectedLoading ? (
            <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
          ) : !selected ? (
            <View style={styles.center}>
              <Ionicons name="finger-print-outline" size={44} color={colors.textDisabled} />
              <Text style={styles.dim}>Pick a lead to see the details.</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
              {/* WhatsApp popup-blocker fallback — shown when the browser
                  refuses to auto-open the wa.me tab. Admin taps this to
                  launch WhatsApp manually. */}
              {waFallbackUrl ? (
                <View style={{
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: "#25D366",
                  backgroundColor: "#25D36612",
                  marginBottom: 14,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                }}>
                  <Ionicons name="logo-whatsapp" size={24} color="#25D366" />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.text, fontSize: 13, fontWeight: "600" }}>
                      WhatsApp tab blocked by browser
                    </Text>
                    <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 2 }}>
                      Tap below to open WhatsApp manually.
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => {
                      if (Platform.OS === "web") window.open(waFallbackUrl!, "_blank");
                      else Linking.openURL(waFallbackUrl!);
                      setWaFallbackUrl(null);
                    }}
                    style={{
                      backgroundColor: "#25D366",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 13 }}>Open</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setWaFallbackUrl(null)} accessibilityRole="button" accessibilityLabel="Close">
                    <Ionicons name="close" size={20} color={colors.textSecondary} />
                  </TouchableOpacity>
                </View>
              ) : null}
              {/* Title bar */}
              <View style={styles.detailHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.detailRef}>{selected.reference}</Text>
                  <Text style={styles.detailTitle}>
                    {selected.vehicle.year} {selected.vehicle.make} {selected.vehicle.model}
                    {selected.vehicle.derivative ? ` ${selected.vehicle.derivative}` : ""}
                  </Text>
                  <Text style={styles.detailSub}>
                    {fmtKm(selected.vehicle.mileage)} • {selected.vehicle.colour || "—"} • {selected.vehicle.transmission || "—"} • {selected.vehicle.fuel_type || "—"}
                  </Text>
                </View>
                <StatusBadge sub={selected} colors={colors} />
              </View>

              {/* Contact */}
              <SectionTitle title="Contact" colors={colors} />
              <View style={styles.grid}>
                <KV label="Name" value={selected.seller.full_name}  colors={colors} />
                <KV label="Phone" value={selected.seller.phone}  colors={colors} />
                <KV label="Email" value={selected.seller.email}  colors={colors} />
                <KV label="Consent IP" value={selected.seller.consent_ip || "—"}  colors={colors} />
                <KV label="Received" value={fmtDateTime(selected.created_at)}  colors={colors} />
                {selected.utm_source ? <KV label="UTM source" value={selected.utm_source}  colors={colors} /> : null}
              </View>

              {/* Kredo Market Values — always available, powers the pricing decision */}
              <SectionTitle title="Kredo Market Values" colors={colors} />
              <View style={{
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 12,
                padding: 14,
                backgroundColor: colors.card,
                marginBottom: 12,
              }}>
                {selected.market_values && selected.market_values.status === "ok" ? (
                  <>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
                      <KredoBox label="Trade" value={selected.market_values.trade_price_zar} colors={colors} accent={colors.success} />
                      <KredoBox label="Retail" value={selected.market_values.retail_price_zar} colors={colors} accent={colors.primary} />
                      <KredoBox label="Adj. Trade" value={selected.market_values.adjusted_trade_zar} colors={colors} />
                      <KredoBox label="Adj. Retail" value={selected.market_values.adjusted_retail_zar} colors={colors} />
                      <KredoBox label="Market" value={selected.market_values.market_price_zar} colors={colors} />
                      <KredoBox label="New List" value={selected.market_values.new_price_zar} colors={colors} />
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}>
                      <Text style={{ color: colors.textSecondary, fontSize: 11 }}>
                        {selected.market_values.mm_code ? `M&M ${selected.market_values.mm_code} • ` : ""}
                        Fetched {fmtDateTime(selected.market_values.fetched_at)}
                      </Text>
                      <TouchableOpacity onPress={fetchKredoValues} disabled={kredoLoading}>
                        <Text style={{ color: colors.primary, fontSize: 12, fontWeight: "700", textDecorationLine: "underline" }}>
                          {kredoLoading ? "Refreshing…" : "Refresh"}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : selected.market_values && selected.market_values.status === "error" ? (
                  <View style={{ alignItems: "center", paddingVertical: 12 }}>
                    <Ionicons name="warning-outline" size={28} color={colors.warning} />
                    <Text style={{ color: colors.text, fontSize: 13, fontWeight: "600", marginTop: 6, textAlign: "center" }}>
                      Kredo lookup failed
                    </Text>
                    <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 4, marginBottom: 12, textAlign: "center", paddingHorizontal: 12 }}>
                      {(selected.market_values as any).error || "Unknown error."}
                    </Text>
                    <TouchableOpacity
                      onPress={fetchKredoValues}
                      disabled={kredoLoading}
                      style={[styles.secondaryBtn, kredoLoading && { opacity: 0.6 }]}
                    >
                      {kredoLoading ? (
                        <ActivityIndicator color={colors.text} />
                      ) : (
                        <>
                          <Ionicons name="refresh" size={13} color={colors.text} />
                          <Text style={styles.secondaryBtnText}>Try again</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={{ alignItems: "center", paddingVertical: 12 }}>
                    <Ionicons name="cash-outline" size={30} color={colors.textSecondary} />
                    <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 6, marginBottom: 12, textAlign: "center" }}>
                      Fetch live Kredo Trade & Retail values to inform your pricing.
                    </Text>
                    <TouchableOpacity
                      testID="fetch-kredo-values-btn"
                      onPress={fetchKredoValues}
                      disabled={kredoLoading}
                      style={[styles.primaryBtn, { paddingHorizontal: 18 }, kredoLoading && { opacity: 0.6 }]}
                    >
                      {kredoLoading ? (
                        <ActivityIndicator color={colors.onPrimary} />
                      ) : (
                        <>
                          <Ionicons name="cloud-download-outline" size={14} color={colors.onPrimary} />
                          <Text style={styles.primaryBtnText}>Fetch Kredo values</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              {/* Vehicle */}
              <SectionTitle title="Vehicle" colors={colors} />
              <View style={styles.grid}>
                <KV label="Fuel" value={selected.vehicle.fuel_type || "—"}  colors={colors} />
                <KV label="Transmission" value={selected.vehicle.transmission || "—"}  colors={colors} />
                <KV label="Year of production" value={(selected.vehicle as any).year_of_production || "—"} colors={colors} />
                <KV label="Year registered" value={(selected.vehicle as any).year_registered || selected.vehicle.year || "—"} colors={colors} />
                <KV label="VIN" value={selected.vehicle.vin || "—"} mono colors={colors} />
                <KV label="Colour" value={selected.vehicle.colour || "—"}  colors={colors} />
                <KV label="Roadworthy" value={selected.vehicle.date_of_test || "—"}  colors={colors} />
              </View>

              {/* Condition */}
              <SectionTitle title="Condition" colors={colors} />
              <View style={styles.grid}>
                <KV label="Overall" value={selected.condition.overall}  colors={colors} />
                <KV label="Service history" value={selected.condition.service_history}  colors={colors} />
                <KV label="Accident / damage" value={selected.condition.accident_damage ? "Yes" : "No"} colors={colors} />
                {selected.condition.damage_notes ? (
                  <KV label="Damage notes" value={selected.condition.damage_notes} wide  colors={colors} />
                ) : null}
              </View>

              {/* Photos */}
              <SectionTitle title="Photos" colors={colors} />
              <View style={styles.photoRow}>
                {["front", "rear", "left", "right", "interior", "dash"].map((slot) => {
                  const uri = selected.photos?.[slot];
                  return (
                    <TouchableOpacity
                      key={slot}
                      style={styles.photo}
                      disabled={!uri}
                      onPress={() => uri && setPhotoZoom(uri)}
                      activeOpacity={0.85}
                    >
                      {uri ? (
                        <Image source={{ uri }} style={StyleSheet.absoluteFill as any} />
                      ) : (
                        <Ionicons name="image-outline" size={22} color={colors.textDisabled} />
                      )}
                      <View style={styles.photoTag}>
                        <Text style={styles.photoTagText}>{slot}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Price / Deliver actions */}
              {selected.status === "pending" ? (
                <View style={styles.priceCard}>
                  <Text style={styles.priceHeader}>Price this lead</Text>
                  <View style={styles.priceRow}>
                    <View style={styles.rInput}>
                      <Text style={styles.rSymbol}>R</Text>
                      <TextInput
                        testID="public-lead-price-input"
                        style={styles.priceInput}
                        value={priceInput}
                        onChangeText={(t) => setPriceInput(t.replace(/[^\d\s]/g, ""))}
                        placeholder="285 000"
                        placeholderTextColor={colors.textDisabled}
                        keyboardType="number-pad"
                      />
                    </View>
                    <TouchableOpacity
                      testID="public-lead-price-btn"
                      style={[styles.primaryBtn, pricing && { opacity: 0.6 }]}
                      onPress={handlePrice}
                      disabled={pricing}
                    >
                      {pricing ? <ActivityIndicator color={colors.onPrimary} /> : (
                        <>
                          <Ionicons name="pricetag" size={14} color={colors.onPrimary} />
                          <Text style={styles.primaryBtnText}>Save price</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    testID="public-lead-notes-input"
                    style={styles.notesInput}
                    value={priceNotes}
                    onChangeText={setPriceNotes}
                    placeholder="Internal notes (optional) — customer sees these on the PDF"
                    placeholderTextColor={colors.textDisabled}
                    multiline
                    numberOfLines={3}
                  />
                </View>
              ) : (
                <View style={styles.deliverCard}>
                  <View style={styles.deliverPricedHead}>
                    <Text style={styles.deliverPricedLabel}>Priced</Text>
                    <Text style={styles.deliverPricedValue}>{fmtZAR(selected.price)}</Text>
                  </View>
                  {selected.price_notes ? (
                    <Text style={styles.deliverNotes}>{selected.price_notes}</Text>
                  ) : null}
                  <View style={{ flexDirection: "row", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                    <TouchableOpacity
                      testID="public-lead-deliver-btn"
                      style={styles.primaryBtn}
                      onPress={openDeliver}
                    >
                      <Ionicons name="paper-plane" size={14} color={colors.onPrimary} />
                      <Text style={styles.primaryBtnText}>
                        {(selected.delivered_email_at || selected.delivered_whatsapp_at) ? "Re-deliver" : "Deliver valuation"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      testID="public-lead-repricing-btn"
                      style={styles.secondaryBtn}
                      onPress={() => {
                        Alert.alert(
                          "Edit price?",
                          "Updating the price will move this lead back to the Priced silo and clear any prior delivery timestamps so you can send a fresh valuation.",
                          [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Edit price",
                              onPress: () => {
                                setPriceInput(String(selected.price || ""));
                                setPriceNotes(selected.price_notes || "");
                                // Flip status locally so the price form re-renders.
                                setSelected({ ...selected, status: "pending" });
                              },
                            },
                          ],
                        );
                      }}
                    >
                      <Ionicons name="create-outline" size={14} color={colors.text} />
                      <Text style={styles.secondaryBtnText}>Edit price</Text>
                    </TouchableOpacity>
                  </View>
                  {(selected.delivered_email_at || selected.delivered_whatsapp_at) ? (
                    <View style={styles.deliveredBox}>
                      <Text style={styles.deliveredHead}>Delivery log</Text>
                      {selected.delivered_whatsapp_at ? (
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginVertical: 3 }}>
                          <Text style={styles.deliveredLine}>
                            <Ionicons name="logo-whatsapp" size={11} color="#25D366" />{" "}
                            WhatsApp • {fmtDateTime(selected.delivered_whatsapp_at)}
                          </Text>
                          <TouchableOpacity
                            testID="reopen-whatsapp-btn"
                            onPress={() => {
                              // Direct synchronous open — this ALWAYS
                              // works because it's fired from the click
                              // event itself. Uses the last persisted
                              // WhatsApp body (already has the tokenised
                              // {{pdf_url}} substituted server-side).
                              const phone = (selected.seller.phone || "").replace(/[^\d]/g, "");
                              const msg = selected.last_whatsapp_message || "";
                              const url = `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
                              if (Platform.OS === "web") window.open(url, "_blank");
                              else Linking.openURL(url);
                            }}
                            style={{
                              backgroundColor: "#25D366",
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 6,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <Ionicons name="open-outline" size={11} color="#FFFFFF" />
                            <Text style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "700" }}>Reopen</Text>
                          </TouchableOpacity>
                        </View>
                      ) : null}
                      {selected.delivered_email_at ? (
                        <Text style={styles.deliveredLine}>
                          <Ionicons name="mail" size={11} color={colors.text} />{" "}
                          Email • {fmtDateTime(selected.delivered_email_at)}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              )}
            </ScrollView>
          )}
        </View>
      </View>

      {/* Deliver modal */}
      <Modal visible={deliverOpen} transparent animationType="fade" onRequestClose={() => setDeliverOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setDeliverOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Deliver valuation</Text>
              <TouchableOpacity onPress={() => setDeliverOpen(false)} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
              <Text style={styles.modalSub}>
                {selected?.reference} • {selected?.vehicle.year} {selected?.vehicle.make} {selected?.vehicle.model}
              </Text>

              {/* Channels */}
              <SectionTitle title="Channels" colors={colors} />
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <ChannelToggle
                  active={waOn}
                  onToggle={() => setWaOn((v) => !v)}
                  icon="logo-whatsapp"
                  label="WhatsApp"
                  hint={selected?.seller.phone}
                  colors={colors}
                />
                <ChannelToggle
                  active={emOn}
                  onToggle={() => setEmOn((v) => !v)}
                  icon="mail"
                  label="Email"
                  hint={selected?.seller.email}
                  colors={colors}
                />
              </View>

              {/* WhatsApp text */}
              {waOn ? (
                <>
                  <SectionTitle title="WhatsApp message" colors={colors} />
                  <Text style={styles.modalHint}>
                    The <Text style={{ fontFamily: fonts.mono }}>{"{{pdf_url}}"}</Text> placeholder is replaced with a
                    secure link to the valuation PDF (valid for 30 days).
                  </Text>
                  <TextInput
                    testID="deliver-wa-textarea"
                    style={styles.modalTextarea}
                    value={waMsg}
                    onChangeText={setWaMsg}
                    multiline
                    numberOfLines={12}
                    textAlignVertical="top"
                  />
                </>
              ) : null}

              {/* Email fields */}
              {emOn ? (
                <>
                  <SectionTitle title="Email" colors={colors} />
                  <Text style={styles.modalLabel}>Subject</Text>
                  <TextInput
                    testID="deliver-email-subject"
                    style={styles.modalInput}
                    value={emSubject}
                    onChangeText={setEmSubject}
                    maxLength={200}
                  />
                  <Text style={[styles.modalLabel, { marginTop: 12 }]}>Body</Text>
                  <TextInput
                    testID="deliver-email-body"
                    style={styles.modalTextarea}
                    value={emBody}
                    onChangeText={setEmBody}
                    multiline
                    numberOfLines={10}
                    textAlignVertical="top"
                  />
                  <Text style={styles.modalHint}>The valuation PDF is attached automatically to this email.</Text>
                </>
              ) : null}

              <View style={{ flexDirection: "row", gap: 8, marginTop: 20 }}>
                <TouchableOpacity
                  testID="deliver-cancel"
                  style={styles.secondaryBtn}
                  onPress={() => setDeliverOpen(false)}
                  disabled={delivering}
                >
                  <Text style={styles.secondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="deliver-send"
                  style={[styles.primaryBtn, { flex: 1 }, delivering && { opacity: 0.6 }]}
                  onPress={handleDeliver}
                  disabled={delivering}
                >
                  {delivering ? <ActivityIndicator color={colors.onPrimary} /> : (
                    <>
                      <Ionicons name="send" size={14} color={colors.onPrimary} />
                      <Text style={styles.primaryBtnText}>Send now</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Photo zoom modal */}
      <Modal visible={!!photoZoom} transparent animationType="fade" onRequestClose={() => setPhotoZoom(null)}>
        <Pressable style={styles.photoZoomScrim} onPress={() => setPhotoZoom(null)}>
          {photoZoom ? <Image source={{ uri: photoZoom }} style={styles.photoZoomImg} resizeMode="contain" /> : null}
        </Pressable>
      </Modal>
    </View>
  );
}

