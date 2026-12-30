// Admin-only campaign planning with access to the original bookings for continuity.
import { pickCreative, type Plan, type Catalogue } from "@/src/features/advertising/Controls";
import { CampaignStudio } from "@/src/features/advertising/CampaignStudio";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import {
  View,
  StyleSheet,
  ScrollView,
  Image,
  useWindowDimensions,
} from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { AdminDialog } from "@/src/features/admin-shell/AdminDialog";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts } from "@/src/theme";
import { CountFilters } from "@/src/features/admin-shell/CountFilters";
import ImageIcon from "lucide-react-native/icons/image";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useCockpitColors, type CockpitPalette } from "@/src/theme/cockpit";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { Tabs, BetaBadge, Badge, Button, Card, EmptyState, PageHeader, Table, sortRows, type Column, type Sort, type Tone } from "@/src/features/admin-shell/ui";
import { sastLocaleDateString } from "@/src/utils/sast";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------
type AdSlot = {
  slot_number: number;
  dealership_id?: string | null;
  dealership_name?: string | null;
  duration_months?: number | null;
  starts_at?: string | null;
  ends_at?: string | null;
  active: boolean;
  has_image: boolean;
  image_base64?: string | null; // the editor's slot: the original, to send back on save
  image_url?: string | null; // the light list: the image by link (#592)
  updated_at?: string | null;
};

type AdsSpec = {
  aspect_ratio: string;
  recommended_width: number;
  recommended_height: number;
  /** Not sent by the server today; shown only when it is. */
  min_width?: number;
  min_height?: number;
  max_bytes: number;
  formats: string[];
};

type Dealership = { id: string; name: string; active?: boolean };

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  try {
    return sastLocaleDateString(iso, "en-ZA", { day: "numeric", month: "short", year: "numeric" });
  } catch { return iso; }
};

const bytesToMB = (b: number) => (b / (1024 * 1024)).toFixed(1);

// -----------------------------------------------------------------------------
// Screen
// -----------------------------------------------------------------------------
export default function AdminAdvertisingScreen() {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const { width: pageWidth } = useWindowDimensions();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [limit, setLimit] = useState(0);
  const [section, setSection] = useState("Planner");
  const [catalogue, setCatalogue] = useState<Catalogue>({ profiles: [], groups: [], provinces: [], rates: [] });
  const [tab, setTab] = useState("campaigns");
  const legacy = tab === "legacy" || !limit;
  const [refreshing, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slots, setSlots] = useState<AdSlot[]>([]);
  const [spec, setSpec] = useState<AdsSpec | null>(null);
  const [dealerships, setDealerships] = useState<Dealership[]>([]);
  const [editing, setEditing] = useState<AdSlot | null>(null);

  const request = useCallback(
    () => Promise.all([apiFetch("/api/admin/ads?light=1"), apiFetch("/api/admin/dealerships?brief=true")]), []);
  const apply = useCallback(([adsRes, dsRes]: any[]) => {
    setSlots(adsRes.slots || []);
    setLimit(adsRes.campaign_limit || 0);
    setCatalogue({ profiles: adsRes.profiles || [], groups: adsRes.groups || [], more_groups: adsRes.more_groups,
      provinces: adsRes.provinces || [], rates: adsRes.rates || [] });
    setPlans(adsRes.campaigns || []);
    setSpec(adsRes.spec || null);
    const list: Dealership[] = (dsRes.dealerships || []).map((d: any) => ({
      id: d.id, name: d.name, active: d.active !== false,
    }));
    list.sort((a, b) => a.name.localeCompare(b.name));
    setDealerships(list);
  }, []);
  const fail = useCallback((e: any) => setError(e?.message || "Failed to load advertising slots"), []);
  const opening = useLoadOnOpen(request, { apply, fail });

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      apply(await request());
    } catch (e: any) {
      fail(e);
    } finally {
      setLoading(false);
    }
  }, [request, apply, fail]);
  const loading = refreshing || opening;

  const [sort, setSort] = useState<Sort | null>({ key: "slot", dir: "asc" });
  const [guide, setGuide] = useState(false);
  const [filter, setFilter] = useState("All slots");
  // "Booked", not "Live": no dealer screen shows adverts today (#216, #1499).
  const states = ["Booked", "Free", "Ended", "Booked, no image"] as const;
  const slotState = (s: AdSlot): { label: typeof states[number]; tone: Tone; rank: number } =>
    !s.dealership_id
      ? { label: "Free", tone: "neutral", rank: 2 }
      : !s.active
        ? { label: "Ended", tone: "warn", rank: 1 }
        : s.has_image
          ? { label: "Booked", tone: "ok", rank: 0 }
          : { label: "Booked, no image", tone: "danger", rank: 0 };
  const visible = filter === "All slots" ? slots : slots.filter(slot => slotState(slot).label === filter);
  const slotColumns: Column<AdSlot>[] = [
    { key: "slot", label: "Slot", width: 70, sortValue: (s) => s.slot_number, render: (s) => <Text style={{ color: colors.text, fontSize: 14, fontWeight: "600" }}>{String(s.slot_number).padStart(2, "0")}</Text> },
    {
      key: "advertiser",
      label: "Advertiser",
      flex: 2,
      sortValue: (s) => (s.dealership_name || "~").toLowerCase(),
      render: (s) => (
        <Text numberOfLines={1} style={{ color: s.dealership_name ? colors.text : colors.textDisabled, fontSize: 14 }}>
          {s.dealership_name || "No advertiser"}
        </Text>
      ),
    },
    { key: "status", label: "Status", flex: 1.3, sortValue: (s) => slotState(s).rank, render: (s) => <Badge label={slotState(s).label} tone={slotState(s).tone} /> },
    {
      key: "runs",
      label: "Booking dates",
      flex: 2,
      sortValue: (s) => s.ends_at || "",
      render: (s) => (
        <Text style={{ color: colors.textSecondary, fontSize: 14 }}>{s.starts_at ? `${fmtDate(s.starts_at)} to ${fmtDate(s.ends_at)}` : "Not booked"}</Text>
      ),
    },
    {
      key: "months",
      label: "Duration", width: 100,
      align: "right",
      sortValue: (s) => s.duration_months || 0,
      render: (s) => (
        <Text style={{ color: colors.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>
          {s.duration_months ? `${s.duration_months} mo` : "—"}
        </Text>
      ),
    },
    {
      key: "edit",
      label: "",
      width: 126,
      align: "right",
      render: (s) => <Button size="small" accessibilityLabel={`${s.dealership_id ? "Edit" : "Book"} slot ${s.slot_number}`} label={s.dealership_id ? "Edit" : "Book slot"}
        loading={openingSlot === s.slot_number} onPress={() => { void openEditor(s.slot_number); }} />,
    },
  ];

  // -------- open editor -------------------------------------------------------
  const lastPressed = useRef(0);
  const [openingSlot, setOpeningSlot] = useState<number | null>(null);
  const openEditor = async (slotNumber: number) => {
    // Fetch full slot detail (including image) before opening the modal. Only the last slot pressed opens (#1499).
    const mine = ++lastPressed.current;
    setOpeningSlot(slotNumber);
    try {
      const r = await apiFetch(`/api/admin/ads/${slotNumber}`);
      if (mine === lastPressed.current) setEditing(r.slot);
    } catch (e: any) {
      if (mine === lastPressed.current) setError(e?.message || "Failed to open slot");
    } finally {
      if (mine === lastPressed.current) setOpeningSlot(null);
    }
  };

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.scroll, { padding: pageWidth < 700 ? 14 : 32 }]} showsVerticalScrollIndicator={false}>
        <PageHeader
          title="Advertising" beta
          description="Plan sponsored cards and check how they fit on each screen."
          actions={<>
            {spec && <Button icon={ImageIcon} label={guide ? "Hide requirements" : "Image requirements"} onPress={() => setGuide(!guide)} />}
            <Button icon={RefreshCw} label="Refresh" disabled={loading} onPress={load} />
          </>}
        />
        <View testID="ads-not-shown" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10,
          paddingHorizontal: 16, paddingVertical: 14, backgroundColor: colors.warnBg, borderWidth: 1, borderColor: colors.warn,
          borderRadius: 10, marginBottom: 16 }}>
          <Text style={{ color: colors.warn, fontSize: 14, fontWeight: "700" }}>Dealers don&apos;t see adverts yet</Text>
          <Text style={{ color: colors.textSecondary, fontSize: 14, flex: 1, minWidth: 200 }}>
            Delivery is off. Saving a campaign or booking a slot never shows it to dealers.
          </Text>
        </View>
        {!!limit && <Tabs label="Advertising" value={tab} onChange={setTab} options={[
          { value: "campaigns", label: "Campaigns", count: plans.length },
          { value: "legacy", label: "Legacy slots" },
        ]} />}
        {legacy && !loading && slots.length > 0 && (
          <CountFilters<string> value={filter} onChange={setFilter} items={[
            { key: "All slots", label: "All slots", count: slots.length, tone: "neutral" },
            ...states.map((key, i) => ({
              key, label: key, count: slots.filter(slot => slotState(slot).label === key).length,
              tone: (["ok", "neutral", "warn", "danger"] as const)[i],
            })),
          ]} />
        )}
        {guide && spec ? (
          <View style={styles.specCard}>
            <View style={styles.specRow}>
              <Ionicons name="information-circle" size={18} color={colors.primary} />
              <Text style={styles.specTitle}>Image requirements</Text>
            </View>
            <View style={styles.specGrid}>
              <SpecItem label="Aspect ratio" value={spec.aspect_ratio} />
              <SpecItem label="Recommended" value={`${spec.recommended_width} × ${spec.recommended_height} px`} />
              {spec.min_width && spec.min_height ? <SpecItem label="Minimum" value={`${spec.min_width} × ${spec.min_height} px`} /> : null}
              <SpecItem label="Max file size" value={`${bytesToMB(spec.max_bytes)} MB`} />
              <SpecItem label="Formats" value={spec.formats.join(", ")} />
              <SpecItem label="Safe zone" value="Centre — edges may crop" />
            </View>
          </View>
        ) : null}

        {error ? (
          <View style={styles.errorRow}>
            <Ionicons name="warning" size={16} color={colors.danger} />
            <Text style={styles.errorTxt}>{error}</Text>
          </View>
        ) : null}

        {/* Slot grid */}
        {loading ? (
          <View style={styles.loadingWrap}>
            <TradeAppLoading size="large" color={colors.primary} />
          </View>
        ) : (
          !legacy ? <CampaignStudio section={section} navigate={setSection} {...catalogue} sites={dealerships.filter(d => d.active)} plans={plans} limit={limit} legacy={slots} reload={load}
            maxBytes={spec?.max_bytes ?? 3145728} /> :
          <Card title="Advert slots" flush testID="ads-slot-table" style={{ overflow: "hidden" }}>
            {!visible.length ? (
              <EmptyState icon={ImageIcon} title={error ? "Slots unavailable" : slots.length ? "No slots match this filter" : "No slots found"} />
            ) : <Table
              columns={slotColumns}
              rows={sortRows(visible, slotColumns, sort)}
              rowKey={(s) => String(s.slot_number)}
              rowTestID={(s) => `ads-slot-${s.slot_number}`}
              sort={sort}
              onSort={setSort}
            />}
          </Card>
        )}
      </ScrollView>

      {editing ? (
        <SlotEditorModal
          key={editing.slot_number}
          slot={editing}
          dealerships={dealerships}
          spec={spec}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      ) : null}
    </View>
  );
}

// -----------------------------------------------------------------------------
// SpecItem
// -----------------------------------------------------------------------------
function SpecItem({ label, value }: { label: string; value: string }) {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.specItem}>
      <Text style={styles.specLbl}>{label}</Text>
      <Text style={styles.specVal}>{value}</Text>
    </View>
  );
}

// -----------------------------------------------------------------------------
// SlotEditorModal
// -----------------------------------------------------------------------------
function SlotEditorModal({
  slot, dealerships, spec, onClose, onSaved,
}: {
  slot: AdSlot;
  dealerships: Dealership[];
  spec: AdsSpec | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  const split = width >= 960;

  const [imageDataUrl, setImageDataUrl] = useState<string | null>(slot.image_base64 || null);
  const [imageBytes, setImageBytes] = useState<number>(0);
  const [dealershipId, setDealershipId] = useState<string>(slot.dealership_id || "");
  const running = !!slot.active && !!slot.dealership_id;
  const [months, setMonths] = useState<number>(running ? 0 : 1);
  const [showDealerDropdown, setShowDealerDropdown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickingImage, setPickingImage] = useState(false);

  // A running booking of the same dealership keeps its dates unless months are added (#1614). Any other needs its own.
  const isExtension = running && slot.dealership_id === dealershipId;
  const least = isExtension ? 0 : 1;
  const term = Math.max(least, months);
  const replaces = running && !!dealershipId && !isExtension;

  const selectedDealer = dealerships.find((d) => d.id === dealershipId);

  // -------- image picker -----------------------------------------------------
  const pickImage = useCallback(async () => {
    setError(null);
    try {
      const picked = await pickCreative(spec?.max_bytes ?? 3145728, () => setPickingImage(true));
      if (!picked) return;
      setImageDataUrl(picked.url);
      setImageBytes(picked.size);
    } catch (e: any) {
      setError(e?.message || "Could not read the selected image");
    } finally {
      setPickingImage(false);
    }
  }, [spec]);

  // -------- save / clear -----------------------------------------------------
  const save = useCallback(async () => {
    setError(null);
    if (!imageDataUrl) { setError("Please upload an image."); return; }
    if (!dealershipId) { setError("Please select an advertiser (dealership)."); return; }
    setSaving(true);
    const asked = authGeneration();
    try {
      const saved = await apiFetch(`/api/admin/ads/${slot.slot_number}`, {
        method: "PUT",
        body: JSON.stringify({
          image_base64: imageDataUrl,
          dealership_id: dealershipId,
          duration_months: term,
        }),
      });
      if (asked !== authGeneration()) return; // signed out meanwhile: nothing to reload or say
      toast.success("Ad saved", `Slot ${slot.slot_number} is updated.${saved?.replaced ? " The earlier booking is in the trash and can be restored from Audit and logs." : ""}`);
      onSaved();
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      setError(e?.message || "Could not save the ad.");
    } finally {
      setSaving(false);
    }
  }, [imageDataUrl, dealershipId, term, slot.slot_number, onSaved]);

  const booked = !!slot.dealership_id || slot.has_image; // a booking without an image can be cleared too (#1614)
  const clear = useCallback(async () => {
    setError(null); setDeleting(true);
    const asked = authGeneration();
    try {
      await apiFetch(`/api/admin/ads/${slot.slot_number}`, { method: "DELETE" });
      if (asked !== authGeneration()) return;
      toast.success("Ad cleared", `Slot ${slot.slot_number} is empty.`);
      onSaved();
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      setError(e?.message || "Could not clear the ad.");
    } finally {
      setDeleting(false);
    }
  }, [slot.slot_number, onSaved]);

  return (
    <AdminDialog size="wide" title={slot.dealership_id ? "Edit advertising placement" : "Book slot"} badge={<BetaBadge />}
      description={`Slot ${slot.slot_number}`} onClose={onClose} closeDisabled={saving || deleting}
      footer={<>
        {booked ? <Button label="Clear slot" variant="danger" loading={deleting} disabled={saving} onPress={clear} /> : null}
        <Button label="Cancel" onPress={onClose} disabled={saving} />
        <Button label={isExtension && term ? "Extend placement" : "Save placement"} variant="primary" loading={saving}
          disabled={!imageDataUrl || !dealershipId} onPress={save} />
      </>}>
            <View style={split && { flexDirection: "row", gap: 28 }}>
              {/* Image preview + upload */}
              <View style={[styles.formSection, split && { flex: 1, minWidth: 0 }]}>
                <Text style={styles.label}>Advertising image</Text>
                <Text style={styles.help}>
                  {spec
                    ? `${spec.aspect_ratio} · ${spec.recommended_width}×${spec.recommended_height}px · max ${bytesToMB(spec.max_bytes)} MB · ${spec.formats.join("/")}`
                    : ""}
                </Text>
                <View style={styles.imagePreviewWrap}>
                  {imageDataUrl ? (
                    <Image source={{ uri: imageDataUrl }} style={styles.imagePreview} resizeMode="contain" />
                  ) : (
                    <View style={styles.imagePreviewEmpty}>
                      <Ionicons name="cloud-upload-outline" size={36} color={colors.textSecondary} />
                      <Text style={styles.imagePreviewEmptyTxt}>No image selected</Text>
                    </View>
                  )}
                </View>
                <TouchableOpacity style={styles.uploadBtn} onPress={() => { void pickImage(); }} disabled={pickingImage}>
                  {pickingImage ? (
                    <TradeAppLoading size="small" color={colors.text} />
                  ) : (
                    <>
                      <Ionicons name="image-outline" size={16} color={colors.text} />
                      <Text style={styles.uploadBtnTxt}>{imageDataUrl ? "Replace image" : "Upload image"}</Text>
                    </>
                  )}
                </TouchableOpacity>
                {imageBytes > 0 ? (
                  <Text style={styles.help}>Selected: {bytesToMB(imageBytes)} MB</Text>
                ) : null}
              </View>

              <View style={split && { flex: 1, minWidth: 0 }}>
                {/* Dealership dropdown */}
                <View style={styles.formSection}>
                  <Text style={styles.label}>Advertiser (registered dealership)</Text>
                  <TouchableOpacity
                    style={styles.dropdownBtn}
                    onPress={() => setShowDealerDropdown((v) => !v)}
                  >
                    <Text style={[styles.dropdownTxt, !selectedDealer && { color: colors.textSecondary }]}>
                      {selectedDealer?.name || "Select a dealership…"}
                    </Text>
                    <Ionicons
                      name={showDealerDropdown ? "chevron-up" : "chevron-down"}
                      size={16}
                      color={colors.text}
                    />
                  </TouchableOpacity>
                  {showDealerDropdown ? (
                    <View style={styles.dropdownList}>
                      <ScrollView style={{ maxHeight: 260 }} nestedScrollEnabled>
                        {dealerships.length === 0 ? (
                          <View style={styles.dropdownEmpty}>
                            <Text style={styles.dropdownEmptyTxt}>No dealerships found.</Text>
                          </View>
                        ) : (
                          dealerships.map((d) => (
                            <TouchableOpacity
                              key={d.id}
                              style={[
                                styles.dropdownItem,
                                d.id === dealershipId && styles.dropdownItemActive,
                              ]}
                              onPress={() => { setDealershipId(d.id); setShowDealerDropdown(false); }}
                            >
                              <Text
                                style={[
                                  styles.dropdownItemTxt,
                                  d.id === dealershipId && styles.dropdownItemTxtActive,
                                ]}
                                numberOfLines={1}
                              >
                                {d.name}
                              </Text>
                              {d.active === false ? (
                                <Text style={styles.dropdownInactive}>inactive</Text>
                              ) : null}
                              {d.id === dealershipId ? (
                                <Ionicons name="checkmark" size={16} color={colors.primary} />
                              ) : null}
                            </TouchableOpacity>
                          ))
                        )}
                      </ScrollView>
                    </View>
                  ) : null}
                </View>

                {/* Duration & cost */}
                <View style={styles.formSection}>
                  <Text style={styles.label}>{isExtension ? "Months to add" : "Duration (months)"}</Text>
                  <View style={styles.stepperRow}>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => setMonths(Math.max(least, term - 1))}
                     accessibilityRole="button" accessibilityLabel="Remove">
                      <Ionicons name="remove" size={16} color={colors.text} />
                    </TouchableOpacity>
                    <View style={styles.stepperValueWrap}>
                      <Text testID="ads-months" style={styles.stepperValue}>{term}</Text>
                      <Text style={styles.stepperLabel}>{term === 1 ? "month" : "months"}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => setMonths(Math.min(60, term + 1))}
                     accessibilityRole="button" accessibilityLabel="Add">
                      <Ionicons name="add" size={16} color={colors.text} />
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Run summary */}
                <View style={styles.costCard}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.costLbl}>{isExtension && term ? "Extension" : "Run"}</Text>
                    <Text style={styles.costHint}>
                      {isExtension && !term ? `The booking keeps its dates, to ${fmtDate(slot.ends_at)}. Add months to extend it.`
                        : `${term} month${term === 1 ? "" : "s"} for ${selectedDealer?.name || "the selected dealership"}`}
                    </Text>
                    {isExtension && term ? (
                      <Text style={styles.costHint}>
                        This extends the existing booking. Delivery stays off.
                      </Text>
                    ) : null}
                    {replaces ? (
                      <Text testID="ads-replaces" style={styles.costHint}>
                        {`This replaces the booking of ${slot.dealership_name || "another dealership"}, which runs to ${fmtDate(slot.ends_at)}. That booking moves to the trash and can be restored from Audit and logs.`}
                      </Text>
                    ) : null}
                  </View>
                </View>

                {error ? (
                  <View style={styles.errorRow}>
                    <Ionicons name="alert-circle" size={16} color={colors.danger} />
                    <Text style={styles.errorTxt}>{error}</Text>
                  </View>
                ) : null}
              </View>
            </View>
    </AdminDialog>
  );
}

// -----------------------------------------------------------------------------
// Styles
// -----------------------------------------------------------------------------
function makeStyles(colors: CockpitPalette) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 32, width: "100%" },

    specCard: {
      marginBottom: 20,
      backgroundColor: colors.paper,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      gap: spacing.sm,
    },
    specRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    specTitle: { color: colors.text, fontSize: 14, fontWeight: "700" },
    specGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
    specItem: { minWidth: 150 },
    specLbl: { color: colors.textSecondary, fontSize: 11, letterSpacing: 1, fontWeight: "700" },
    specVal: { color: colors.text, fontSize: 14, fontWeight: "600", marginTop: 2 },

    errorRow: {
      marginBottom: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: "rgba(255,80,80,0.10)",
      borderWidth: 1,
      borderColor: "rgba(255,80,80,0.30)",
    },
    errorTxt: { flex: 1, color: colors.danger, fontSize: 13 },

    loadingWrap: { padding: spacing.xl, alignItems: "center" },

    // --- modal ---

    formSection: { gap: 6, marginBottom: spacing.md },
    label: { color: colors.text, fontSize: 13, fontWeight: "700" },
    help: { color: colors.textSecondary, fontSize: 12 },

    imagePreviewWrap: {
      width: "100%",
      aspectRatio: 16 / 10,
      borderRadius: radius.md,
      overflow: "hidden",
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.border,
      marginTop: 4,
    },
    imagePreview: { width: "100%", height: "100%" },
    imagePreviewEmpty: {
      width: "100%", height: "100%",
      alignItems: "center", justifyContent: "center", gap: 6,
      borderStyle: "dashed", borderWidth: 1, borderColor: colors.border,
    },
    imagePreviewEmptyTxt: { color: colors.textSecondary, fontSize: 13 },
    uploadBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      marginTop: 8,
    },
    uploadBtnTxt: { color: colors.text, fontSize: 13, fontWeight: "700" },

    dropdownBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    dropdownTxt: { flexShrink: 1, color: colors.text, fontSize: 14, fontWeight: "600" },
    dropdownList: {
      borderWidth: 1, borderColor: colors.border,
      borderRadius: radius.md,
      backgroundColor: colors.paper,
      marginTop: 4,
      overflow: "hidden",
    },
    dropdownItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      borderBottomWidth: 1, borderBottomColor: colors.border,
    },
    dropdownItemActive: { backgroundColor: colors.cardElev },
    dropdownItemTxt: { color: colors.text, fontSize: 13, flex: 1 },
    dropdownItemTxtActive: { fontWeight: "700" },
    dropdownInactive: { color: colors.textSecondary, fontSize: 10, letterSpacing: 1, fontWeight: "700" },
    dropdownEmpty: { padding: spacing.md, alignItems: "center" },
    dropdownEmptyTxt: { color: colors.textSecondary, fontSize: 13 },

    stepperRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.md,
      marginTop: 4,
    },
    stepperBtn: {
      width: 40, height: 40, borderRadius: 20,
      alignItems: "center", justifyContent: "center",
      borderWidth: 1, borderColor: colors.border,
      backgroundColor: colors.card,
    },
    stepperValueWrap: { alignItems: "center", justifyContent: "center", minWidth: 80 },
    stepperValue: {
      color: colors.text, fontSize: 24, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"],
    },
    stepperLabel: { color: colors.textSecondary, fontSize: 12, letterSpacing: 1, fontWeight: "700" },

    costCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.md,
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: "rgba(46,204,113,0.08)",
      borderWidth: 1,
      borderColor: "rgba(46,204,113,0.25)",
    },
    costLbl: { color: colors.textSecondary, fontSize: 11, letterSpacing: 1, fontWeight: "800" },
    costHint: { color: colors.textSecondary, fontSize: 12, marginTop: 4, lineHeight: 17 },

  });
}
