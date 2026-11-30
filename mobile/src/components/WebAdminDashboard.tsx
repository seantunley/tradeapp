import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ActivityIndicator, ScrollView, Image, TextInput, useWindowDimensions, Modal, Pressable, Animated, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts, BRAND } from "@/src/theme";
import { useThemeColors, useThemeMode, type Palette } from "@/src/theme/ThemeContext";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
// BillingScreen (dealer usage-stats view) — no longer used by the admin
// dashboard. Kept out of the import graph for clarity; the dealer app
// still resolves it via its own /(app)/billing route.
import AdminBillingCockpit from "@/src/components/AdminBillingCockpit";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import DealersScreen from "@/app/(app)/dealers";
import AdminRewardsScreen from "@/src/components/AdminRewardsScreen";
import AdminAdvertisingScreen from "@/src/components/AdminAdvertisingScreen";
import AdminPartnerApiScreen from "@/src/components/AdminPartnerApiScreen";
import AdminCatalogueScreen from "@/src/components/AdminCatalogueScreen";
import VinHistoryCompareModal from "@/src/components/VinHistoryCompareModal";
import PhotoCarousel, { CarouselPhoto } from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import ComparableListingsCard from "@/src/components/ComparableListingsCard";
import WeBuyCarsListingsCard from "@/src/components/WeBuyCarsListingsCard";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import { computeServiceGap, formatMonthsAgo, formatKm, formatMoneyInput, parseRand, formatZAR } from "@/src/utils/format";
import { resolvePhoto } from "@/src/utils/vehicle-detail";

type ReconItem = {
  label: string;
  category?: string | null;
  amount_zar: number;
  photo?: string | null;
  photos?: string[];
};

type Submission = {
  id: string;
  reference?: string;
  dealer_name?: string;
  submitted_by_name?: string | null;
  submitted_by_job_title?: string | null;
  submitted_at?: string | null;
  dealership_id?: string | null;
  company_name?: string;
  make_name: string;
  model_name: string;
  derivative_name: string;
  year: number;
  mileage: number;
  colour: string;
  condition: number;
  status: "pending" | "priced" | "declined";
  bucket?: "incoming" | "priced" | "archived";
  price: number | null;
  priced_at?: string | null;
  created_at: string;
  factory_warranty?: boolean;
  factory_warranty_status?: "active" | "expired" | null;
  maintenance_plan_status?: "active" | "expired" | null;
  accident_damage?: boolean;
  front_photo?: string | null;
  unseen?: boolean;
  // M&M catalogue code — stored at submit time; TU fallback.
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
};

// Resolve the M&M catalogue code for an admin list row.
function _resolveSubMmCode(s: {
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
}): string | null {
  const stored = s.mm_code;
  if (stored && String(stored).toUpperCase() !== "FREETEXT") {
    const t = String(stored).trim();
    if (t) return t;
  }
  const tu = s.tu_values_mm_code;
  if (tu) {
    const t = String(tu).trim();
    if (t) return t;
  }
  return null;
}

type SubmissionFull = Submission & {
  submitter_profile_pic?: string | null;
  submitter_cover_photo?: string | null;
  photos?: Record<string, string>;
  dealer_email?: string;
  dealer_phone?: string;
  dealer_first_name?: string;
  license_disk_data?: string;
  price_notes?: string | null;
  fuel_type?: string;
  year_of_production?: number;
  transmission?: string;
  year_registered?: number;
  variant_manufacture_range?: { min?: number; max?: number } | null;
  // Legacy fields
  exterior_condition?: number;
  tyre_condition?: number;
  // Four condition pillars
  mechanical_condition?: number;
  cosmetic_condition?: number;
  interior_condition?: number;
  history_condition?: number;
  windscreen_condition?: string;
  service_history?: string;
  last_service_date?: string;
  last_service_mileage?: number | null;
  paint_evidence?: boolean;
  paint_quality?: string | null;
  accident_damage_types?: string[];
  reconditioning_items?: ReconItem[];
  reconditioning_total_zar?: number;
  vin?: string;
  engine_number?: string;
  rim_size?: number | null;
  market_analysis?: {
    analysis: {
      estimated_market_range_zar?: { low: number; high: number; typical: number };
      trade_price_estimate_zar?: number;
      retail_price_estimate_zar?: number;
      listings_summary?: string;
      key_factors?: string[];
      confidence?: string;
      disclaimer?: string;
    };
    generated_at: string;
  } | null;
  tyre_estimate?: {
    estimate: {
      tyre_spec?: string;
      per_tyre_range_zar?: { low: number; high: number; typical: number };
      set_of_four_zar?: { low: number; high: number; typical: number };
      fitment_and_balance_zar?: number;
      total_replacement_estimate_zar?: number;
      recommended_brands?: string[];
      notes?: string;
      confidence?: string;
      disclaimer?: string;
      raw?: string;
    };
    generated_at: string;
  } | null;

  // Kredo cached vehicle-values snapshot (locked at valuation).
  market_values?: {
    status?: "ok" | "loading" | "error";
    new_list_price_zar?: number | null;
    retail_price_zar?: number | null;
    trade_price_zar?: number | null;
    mm_code?: string | null;
    fetched_at?: string | null;
    error?: string | null;
  } | null;

  // Bimmervin cached factory-order snapshot (BMW/MINI/Rolls/ALPINA only).
  bimmer_spec?: {
    status?: "ok" | "error";
    vin?: string;
    series?: string | null;
    type_key?: string | null;
    colour_code?: string | null;
    fabric_code?: string | null;
    build_date?: string | null;
    options?: { code: string; kind: string; description?: string | null }[];
    captured_at?: string | null;
    error?: string | null;
  } | null;

  // Ordered VIN-linked reports (Lightstone / CarVertical / CarTrust).
  report_orders?: {
    id: string;
    type: string;
    name?: string;
    status?: string;
    ordered_at?: string;
    completed_at?: string | null;
    cost_zar?: number | null;
    pdf_url?: string | null;
  }[];

  // Cached Kredo VIN history (accident / claim history).
  kredo_vin_history?: {
    status?: "ok" | "error" | "loading";
    fetched_at?: string | null;
    data?: any;
    error?: string | null;
  } | null;

  // Full offer history — every price change with timestamp + notes.
  // Field names match the backend `price_history[]` schema.
  price_history?: {
    id?: string;
    action?: "offer" | "update";
    previous_price?: number | null;
    new_price: number;
    previous_notes?: string | null;
    new_notes?: string | null;
    comment?: string | null;
    admin_id?: string | null;
    admin_name?: string | null;
    at?: string;
  }[];
  // Dealer-private deal tracking. Admin sees this READ-ONLY. Pricing
  // agents never see it (backend strips it upstream).
  deal?: {
    done?: boolean | null;
    purchased_at?: string | null;
    purchase_price_zar?: number | null;
    sold?: boolean | null;
    sold_at?: string | null;
    recon_cost_zar?: number | null;
    sale_price_zar?: number | null;
    updated_at?: string | null;
    updated_by_name?: string | null;
  } | null;
  deal_profit?: {
    purchase_price_zar: number | null;
    recon_cost_zar: number | null;
    sale_price_zar: number | null;
    cost_basis_zar: number | null;
    profit_zar: number | null;
    margin_pct: number | null;
  } | null;
};

const PHOTO_ORDER: { key: string; fallback?: string; label: string }[] = [
  { key: "front_quarter", label: "Front Quarter" },
  { key: "front", label: "Front" },
  { key: "driver_side", fallback: "side_right", label: "Driver's Side" },
  { key: "passenger_side", fallback: "side_left", label: "Passenger Side" },
  { key: "rear", label: "Rear" },
  { key: "interior", label: "Interior" },
];

/** Format a ZAR amount for the market-value + report cost tiles. */
function fmtZar(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v) || v === 0) return "—";
  return `R ${Number(v).toLocaleString("en-ZA", { maximumFractionDigits: 0 })}`;
}

/** Turn a report_orders type slug into a human title matching the mobile UI. */
function formatReportName(type: string): string {
  const map: Record<string, string> = {
    lightstone: "Lightstone Report",
    carvertical: "CarVertical Report",
    kredo_cartrust: "CarTrust Report",
  };
  return map[type] || type.replace(/_/g, " ");
}

type Bucket = "incoming" | "priced" | "archived";
type CockpitView = "home" | "submissions" | "dealers" | "billing" | "rewards" | "ads" | "catalogue" | "partner-api";

export default function WebAdminDashboard({ onLogout }: { onLogout: () => void }) {
  const colors = useThemeColors();
  const themeMode = useThemeMode();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  // Batch B.5: wide-web guard for the 65/35 right-pane grid.
  const isWideGrid = Platform.OS === "web" && width >= 1024;
  const [view, setView] = useState<CockpitView>("home");
  const [subs, setSubs] = useState<Submission[]>([]);
  const [counts, setCounts] = useState<Record<Bucket, number>>({ incoming: 0, priced: 0, archived: 0 });
  // Public leads Pending count. Rendered inside the same "Incoming"
  // lighthouse tile on the cockpit home so an admin can't miss a
  // fresh public submission that's still awaiting a price. Kept in a
  // separate state (rather than merged into `counts.incoming`)
  // because the two lists are stored in different collections and
  // travel through independent pricing workflows — surfacing them
  // separately in the UI mirrors that.
  const [publicPendingCount, setPublicPendingCount] = useState<number>(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<SubmissionFull | null>(null);
  // ---- VIN history compare state ------------------------------------------
  // Fires whenever a submission is loaded and populates with sibling
  // submissions for the same VIN. Used to auto-pop a compare modal on
  // first view + to power the persistent "Compare Previous (N)" chip.
  const [vinMatches, setVinMatches] = useState<any[]>([]);
  const [vinCompareOpen, setVinCompareOpen] = useState(false);
  // Guard so the auto-open only fires ONCE per submission-id per admin session.
  const [vinAutoOpenedFor, setVinAutoOpenedFor] = useState<Set<string>>(new Set());

  // Pulsing animation for the "Compare Previous" banner. A gentle
  // scale + opacity loop draws the admin's eye without being noisy.
  // Uses useNativeDriver: false because opacity on Web with the
  // native driver has occasional glitches under React Native Web.
  const vinPulseScale = useRef(new Animated.Value(1)).current;
  const vinPulseOpacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (vinMatches.length === 0) return;
    const scaleLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(vinPulseScale, {
          toValue: 1.03,
          duration: 700,
          useNativeDriver: false,
        }),
        Animated.timing(vinPulseScale, {
          toValue: 1.0,
          duration: 700,
          useNativeDriver: false,
        }),
      ]),
    );
    const opacityLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(vinPulseOpacity, {
          toValue: 0.78,
          duration: 700,
          useNativeDriver: false,
        }),
        Animated.timing(vinPulseOpacity, {
          toValue: 1,
          duration: 700,
          useNativeDriver: false,
        }),
      ]),
    );
    scaleLoop.start();
    opacityLoop.start();
    return () => {
      scaleLoop.stop();
      opacityLoop.stop();
    };
  }, [vinMatches.length, vinPulseScale, vinPulseOpacity]);

  // Pulsing animation for the INCOMING stat card on the Home screen.
  // Fires only while there is at least one submission in the incoming
  // bucket, so the admin's eye is drawn to pending work as soon as
  // they land on the cockpit. Border-color + shadow modulate together.
  const incomingPulse = useRef(new Animated.Value(0)).current;
  const incomingSweep = useRef(new Animated.Value(0)).current;
  // Intermittent horizontal wobble — see the attention-effect
  // useEffect below for the full choreography.
  const incomingWobble = useRef(new Animated.Value(0)).current;
  const [loading, setLoading] = useState(true);
  const [bucket, setBucket] = useState<Bucket>("incoming");
  const [search, setSearch] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [notesInput, setNotesInput] = useState("");
  const [priceSubmitting, setPriceSubmitting] = useState(false);
  // Update-price modal state — kept separate from the initial-offer
  // input so the two flows don't step on each other. The modal enforces
  // a mandatory rationale comment which is logged into `price_history`.
  const [priceUpdateOpen, setPriceUpdateOpen] = useState(false);
  const [priceUpdateInput, setPriceUpdateInput] = useState("");
  const [priceUpdateComment, setPriceUpdateComment] = useState("");
  const [priceUpdateNotes, setPriceUpdateNotes] = useState("");
  const [analysing, setAnalysing] = useState(false);
  const [estimatingTyres, setEstimatingTyres] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [carouselIdx, setCarouselIdx] = useState<number | null>(null);
  const [conditionInfoOpen, setConditionInfoOpen] = useState(false);

  // Cover Offers received on the selected submission — placed by Pricing
  // Agents. Admins see them alongside the Offer History for full context.
  type CoverOffer = {
    id: string;
    price_zar: number;
    note?: string | null;
    created_at: string;
    agent_name?: string | null;
    agent_phone?: string | null;
    agent_dealership_name?: string | null;
  };
  const [coverOffers, setCoverOffers] = useState<CoverOffer[]>([]);
  useEffect(() => {
    if (!selectedId) {
      setCoverOffers([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch(`/api/submissions/${selectedId}/covers`);
        if (!cancelled) setCoverOffers((r?.covers as CoverOffer[]) || []);
      } catch {
        if (!cancelled) setCoverOffers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const loadList = useCallback(async () => {
    try {
      const data = await apiFetch("/api/admin/submissions");
      const items: Submission[] = data.submissions || [];
      setSubs(items);
      if (data.counts) {
        setCounts(data.counts);
      } else {
        const c: Record<Bucket, number> = { incoming: 0, priced: 0, archived: 0 };
        items.forEach((s) => {
          const b = (s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming")) as Bucket;
          c[b] = (c[b] || 0) + 1;
        });
        setCounts(c);
      }
    } catch (e) {
      console.log(e);
    } finally {
      setLoading(false);
    }
    // Public leads piggy-back fetch intentionally removed —
    // the /get-valuation flow is retired from the UI. Keep
    // `publicPendingCount` at its initial 0 so the breakdown
    // UI falls through to the dealer-only "N submissions need
    // pricing" branch.
  }, []);

  const loadSelected = useCallback(async () => {
    if (!selectedId) {
      setSelected(null);
      setVinMatches([]);
      return;
    }
    try {
      const data = await apiFetch(`/api/submissions/${selectedId}`);
      setSelected(data.submission);
      setPriceInput(data.submission.price ? String(data.submission.price) : "");
      setNotesInput(data.submission.price_notes || "");

      // Fetch previous VIN matches in parallel (best-effort — this
      // should never block the main detail view).
      try {
        const vinData = await apiFetch(
          `/api/admin/submissions/${selectedId}/vin-history`
        );
        const matches = (vinData?.matches || []) as any[];
        setVinMatches(matches);
        // Auto-open the compare modal the FIRST time an admin sees
        // this submission and there's at least one prior match. Guard
        // via `vinAutoOpenedFor` so we don't re-pop it every time the
        // user navigates back to the same file within this session.
        if (matches.length > 0 && !vinAutoOpenedFor.has(selectedId)) {
          setVinCompareOpen(true);
          setVinAutoOpenedFor((prev) => new Set(prev).add(selectedId));
        }
      } catch (vinErr) {
        // Non-fatal — just skip the compare feature for this file.
        console.log("vin-history fetch failed:", vinErr);
        setVinMatches([]);
      }
    } catch (e) {
      console.log(e);
    }
  }, [selectedId, vinAutoOpenedFor]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadSelected();
  }, [loadSelected]);

  const carouselPhotos: CarouselPhoto[] = useMemo(() => {
    if (!selected) return [];
    const main = PHOTO_ORDER.map((p) => ({
      uri: resolvePhoto(selected.photos, p.key, p.fallback),
      label: p.label,
    })).filter((p) => !!p.uri);
    const reconPhotos: CarouselPhoto[] = (selected.reconditioning_items || []).flatMap((r: any) => {
      const label = r?.category || r?.label || "Recon";
      const list: string[] = Array.isArray(r?.photos) && r.photos.length > 0
        ? r.photos.filter((x: any) => typeof x === "string" && x)
        : r?.photo
          ? [r.photo]
          : [];
      return list.map((uri) => ({ uri, label: `Recon · ${label}` }));
    });
    return [...main, ...reconPhotos];
  }, [selected]);

  const averageRating = useMemo(() => {
    if (!selected) return null;
    // Weighted overall condition: Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%.
    const m = selected.mechanical_condition;
    const c = selected.cosmetic_condition;
    const i = selected.interior_condition;
    const h = selected.history_condition;
    if ([m, c, i, h].every((x) => typeof x === "number" && x > 0)) {
      return (m as number) * 0.3 + (c as number) * 0.25 + (i as number) * 0.25 + (h as number) * 0.2;
    }
    const partial: [number, number][] = [
      [m as number, 0.3],
      [c as number, 0.25],
      [i as number, 0.25],
      [h as number, 0.2],
    ].filter(([v]) => typeof v === "number" && v > 0) as [number, number][];
    if (partial.length > 0) {
      const totalW = partial.reduce((s, [, w]) => s + w, 0);
      return partial.reduce((s, [v, w]) => s + v * w, 0) / totalW;
    }
    const legacy = [
      selected.exterior_condition,
      selected.interior_condition,
      selected.tyre_condition,
    ].filter((x): x is number => typeof x === "number" && x > 0);
    if (legacy.length === 0) return null;
    return legacy.reduce((a, b) => a + b, 0) / legacy.length;
  }, [selected]);

  const filtered = subs.filter((s) => {
    const b = (s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming")) as Bucket;
    if (b !== bucket) return false;
    if (search) {
      const q = search.toLowerCase();
      const hay = `${s.reference ?? ""} ${s.make_name} ${s.model_name} ${s.derivative_name} ${
        s.dealer_name ?? ""
      } ${s.company_name ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handlePrice = async () => {
    if (!selected) return;
    const price = parseRand(priceInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      alert("Enter a valid price");
      return;
    }
    setPriceSubmitting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({ price, notes: notesInput.trim() || null }),
      });
      await loadList();
      await loadSelected();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setPriceSubmitting(false);
    }
  };

  // Open the "Update Price" modal. Seeds it with the current price and
  // notes so the admin only has to change what actually differs. The
  // comment field starts empty and is mandatory — enforced both here
  // and on the backend.
  const openPriceUpdate = () => {
    if (!selected) return;
    setPriceUpdateInput(
      selected.price != null
        ? formatMoneyInput(String(selected.price))
        : "",
    );
    setPriceUpdateNotes(selected.price_notes || "");
    setPriceUpdateComment("");
    setPriceUpdateOpen(true);
  };

  const handlePriceUpdate = async () => {
    if (!selected) return;
    const price = parseRand(priceUpdateInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      alert("Enter a valid new price.");
      return;
    }
    const comment = priceUpdateComment.trim();
    if (comment.length < 3) {
      alert("Please add a reason (at least 3 characters) for the price change.");
      return;
    }
    setPriceSubmitting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({
          price,
          notes: priceUpdateNotes.trim() || null,
          change_comment: comment,
        }),
      });
      setPriceUpdateOpen(false);
      await loadList();
      await loadSelected();
    } catch (e: any) {
      alert(e.message || "Could not update price.");
    } finally {
      setPriceSubmitting(false);
    }
  };

  const handleAnalyse = async () => {
    if (!selected) return;
    setAnalysing(true);
    try {
      const data = await apiFetch(`/api/submissions/${selected.id}/market-analysis`, {
        method: "POST",
      });
      setSelected({ ...selected, market_analysis: data });
    } catch (e: any) {
      alert(e.message);
    } finally {
      setAnalysing(false);
    }
  };

  const handleTyreEstimate = async () => {
    if (!selected) return;
    setEstimatingTyres(true);
    try {
      const data = await apiFetch(`/api/submissions/${selected.id}/tyre-estimate`, {
        method: "POST",
      });
      setSelected({ ...selected, tyre_estimate: data });
    } catch (e: any) {
      alert(e.message);
    } finally {
      setEstimatingTyres(false);
    }
  };

  const handleDelete = async () => {
    if (!selected) return;
    if (!confirm(`Delete ${selected.reference ?? "this vehicle"}? Cannot be undone.`)) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}`, { method: "DELETE" });
      setSelectedId(null);
      setSelected(null);
      await loadList();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setDeleting(false);
    }
  };

  const exportCsv = () => {
    const rows = [
      [
        "Reference",
        "Status",
        "Price",
        "Year",
        "Make",
        "Model",
        "Derivative",
        "Mileage",
        "Colour",
        "Condition",
        "Dealer",
        "Company",
        "Submitted",
      ],
      ...filtered.map((s) => [
        s.reference ?? "",
        s.status,
        s.price ?? "",
        s.year,
        s.make_name,
        s.model_name,
        s.derivative_name,
        s.mileage,
        s.colour,
        s.condition,
        s.dealer_name ?? "",
        s.company_name ?? "",
        s.created_at,
      ]),
    ];
    const csv = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    // @ts-ignore - web-only
    const blob = new Blob([csv], { type: "text/csv" });
    // @ts-ignore
    const url = URL.createObjectURL(blob);
    // @ts-ignore
    const a = document.createElement("a");
    a.href = url;
    a.download = `tradeapp-submissions-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    // @ts-ignore
    URL.revokeObjectURL(url);
  };

  const pendingCount = counts.incoming;
  const pricedCount = counts.priced;
  const archivedCount = counts.archived;

  // Combined "Incoming" figure — dealer submissions + public-lead
  // submissions that are still Pending. Drives both the lighthouse
  // pulse and the big number rendered on the tile so admins never
  // miss a fresh submission from either channel.
  const incomingTotal = pendingCount + publicPendingCount;

  // Attention effect for the INCOMING tile when there's ANY pending
  // work (dealer OR public). Replaced the previous "lighthouse"
  // rotating-beam animation with a fresh 3-layer scheme the user
  // liked better in review:
  //
  //   1. `incomingPulse` (0→1→0, ~900 ms each way)
  //        → drives a neon breathing border/glow whose colour ALSO
  //          shifts between amber (`colors.warning`) and hot pink
  //          (`colors.danger`) as the pulse peaks. The two-tone glow
  //          reads as more "alarm" than a pure amber halo without
  //          being jarring, and photographs / screencasts well.
  //
  //   2. `incomingSweep` (0→1 loop, 2.0 s)
  //        → drives a translucent HIGHLIGHT BAR that sweeps
  //          left-to-right across the tile (think Windows-loading
  //          shimmer) so the eye is drawn horizontally through the
  //          number even when peripheral vision is elsewhere on the
  //          page. Not a rotating beam — a linear scan.
  //
  //   3. `incomingWobble` (0→1→0 nudged every 4 s)
  //        → drives a tiny 3-frame horizontal wobble that runs once
  //          every four seconds so the tile has an intermittent
  //          "surprise" motion cue in addition to the continuous
  //          breathing. On accessible/reduced-motion browsers this
  //          layer is effectively invisible.
  useEffect(() => {
    if (incomingTotal < 1) {
      incomingPulse.setValue(0);
      incomingSweep.setValue(0);
      incomingWobble.setValue(0);
      return;
    }
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(incomingPulse, { toValue: 1, duration: 900, useNativeDriver: false }),
        Animated.timing(incomingPulse, { toValue: 0, duration: 900, useNativeDriver: false }),
      ]),
    );
    const sweep = Animated.loop(
      Animated.timing(incomingSweep, {
        toValue: 1, duration: 2000, useNativeDriver: false, isInteraction: false,
      }),
    );
    // Wobble: rest for 3.2 s, then a two-cycle shake (-1 → +1 → 0),
    // then loop. Uses composite Animated.sequence rather than raw
    // setInterval so it lives inside the RN animation scheduler.
    const wobble = Animated.loop(
      Animated.sequence([
        Animated.delay(3200),
        Animated.timing(incomingWobble, { toValue: -1, duration: 80, useNativeDriver: false }),
        Animated.timing(incomingWobble, { toValue: 1, duration: 120, useNativeDriver: false }),
        Animated.timing(incomingWobble, { toValue: -0.6, duration: 100, useNativeDriver: false }),
        Animated.timing(incomingWobble, { toValue: 0, duration: 120, useNativeDriver: false }),
      ]),
    );
    pulse.start();
    sweep.start();
    wobble.start();
    return () => {
      pulse.stop();
      sweep.stop();
      wobble.stop();
      incomingSweep.setValue(0);
      incomingWobble.setValue(0);
    };
  }, [incomingTotal, incomingPulse, incomingSweep, incomingWobble]);

  // -------- Month-to-date roll-up for the Cockpit Home landing --------
  // Fetched from /api/admin/stats/home-mtd. Loaded once when the Home view
  // is first rendered and refreshed each time the admin lands on Home.
  type MtdStats = {
    period: { start: string; end: string; month: string };
    evaluations: { priced_count: number; billable_count: number };
    reports: {
      count: number;
      amount_zar: number;
      by_type: { type: string; name: string; count: number; amount_zar: number }[];
    };
    covers: { count: number; total_zar: number };
    billing: {
      submission_amount_zar: number;
      report_amount_zar: number;
      cover_fee_amount_zar: number;
      cover_fee_count: number;
      advertising_amount_zar: number;
      advertising_count: number;
      total_zar: number;
      submission_fee_zar: number;
    };
  };
  const [mtd, setMtd] = useState<MtdStats | null>(null);
  const [mtdLoading, setMtdLoading] = useState(false);

  const loadMtd = useCallback(async () => {
    setMtdLoading(true);
    try {
      const data = await apiFetch("/api/admin/stats/home-mtd");
      setMtd(data as MtdStats);
    } catch (e) {
      console.log(e);
    } finally {
      setMtdLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === "home") loadMtd();
  }, [view, loadMtd]);

  // Deal-outcomes broken down per dealership (per user request: no
  // global roll-up on the cockpit home; each dealership's stats sit in
  // its own expandable row so admins can chase pending outcomes
  // specifically). The tile is collapsed by default and only fetches
  // when opened, so the extra query cost is opt-in.
  type DealerOutcome = {
    dealership_id: string;
    name: string;
    pending: number;
    deal_done: number;
    no_deal: number;
    sold: number;
    gross_profit_zar: number;
    total: number;
  };
  // Deal Outcomes state preserved — JSX relocates to Billing in Batch D.1
  // (follow-up). Everything from `dealerOutcomes` down to the
  // `useEffect` auto-loader stays in-file so the Billing view can mount
  // this block without re-wiring state or fetch handlers.
  const [dealerOutcomes, setDealerOutcomes] = useState<DealerOutcome[] | null>(null);
  const [dealerOutcomesOpen, setDealerOutcomesOpen] = useState(false);
  const [dealerOutcomesLoading, setDealerOutcomesLoading] = useState(false);
  const loadDealerOutcomes = useCallback(async () => {
    setDealerOutcomesLoading(true);
    try {
      const r = await apiFetch("/api/admin/stats/deal-outcomes-by-dealer");
      const list = (r as any)?.dealers;
      if (Array.isArray(list)) setDealerOutcomes(list as DealerOutcome[]);
    } catch (e) {
      console.log(e);
    } finally {
      setDealerOutcomesLoading(false);
    }
  }, []);
  // Auto-load the FIRST time the section is expanded, and every time
  // the admin returns to the Home view AFTER a load (to keep counts
  // fresh). Doesn't nag the endpoint when the section is closed.
  useEffect(() => {
    if (view === "home" && dealerOutcomesOpen) loadDealerOutcomes();
  }, [view, dealerOutcomesOpen, loadDealerOutcomes]);

  const monthLabel = useMemo(() => {
    if (!mtd?.period?.month) return "This month";
    try {
      const [y, m] = mtd.period.month.split("-").map((x) => parseInt(x, 10));
      const d = new Date(Date.UTC(y, m - 1, 1));
      return d.toLocaleString(undefined, { month: "long", year: "numeric" });
    } catch {
      return "This month";
    }
  }, [mtd]);

  const fmtZAR = formatZAR; // one shared formatter (APP-11)

  // -------------------------------------------------------------------------
  // Batch D — derived values for the rebuilt Admin Home layout. All derived
  // from existing state/context; no new network calls, no new persisted state.
  const { user: _authedUser } = useAuth();
  const avatarInitials = useMemo(() => {
    const first = _authedUser?.dealer_info?.first_name;
    const last = _authedUser?.dealer_info?.last_name;
    const init = `${(first || "").trim().charAt(0)}${(last || "").trim().charAt(0)}`.toUpperCase();
    if (init) return init;
    const email = _authedUser?.email;
    return email ? email.charAt(0).toUpperCase() : "A";
  }, [_authedUser]);
  const todayLabel = useMemo(() => {
    try {
      return new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    } catch {
      return "";
    }
  }, []);
  // Four most-recent incoming submissions for the bottom-left table.
  // `bucket` is normalised on the server (see loadList); fall back to a
  // `status === "pending"` filter if a row didn't ship a bucket.
  const homeIncomingRows = useMemo(() => {
    const incoming = subs.filter(
      (s) => (s.bucket ? s.bucket === "incoming" : s.status === "pending"),
    );
    incoming.sort((a, b) => {
      const ak = a.submitted_at || a.created_at || "";
      const bk = b.submitted_at || b.created_at || "";
      return bk.localeCompare(ak);
    });
    return incoming.slice(0, 4);
  }, [subs]);
  // Semantic chip for the Incoming-submissions table status column.
  const homeStatusChip = useCallback((s: Submission) => {
    const status = s.status;
    if (status === "priced") return { label: "Priced", bg: "#1F7A3A22", fg: "#4ADE80" };
    if (status === "declined") return { label: "Declined", bg: "#E5484D22", fg: "#F87171" };
    return { label: "Pending", bg: "#F59E0B22", fg: "#FBBF24" };
  }, []);


  return (
    <View style={styles.root}>
      {/* Top bar */}
      <View style={styles.topbar}>
        <View style={styles.topbarLeft}>
          <Image
            source={themeMode === "light" ? BRAND.logoLight : BRAND.logo}
            style={styles.logo}
            resizeMode="contain"
            accessibilityLabel="TradeAPP"
          />
          <View style={styles.divider} />
          <Text style={styles.topbarSub}>ADMIN COCKPIT</Text>
          <View style={{ width: 12 }} />
          <View style={styles.viewSwitch}>
            <TouchableOpacity
              testID="cockpit-view-home"
              style={[styles.viewBtn, view === "home" && styles.viewBtnActive]}
              onPress={() => setView("home")}
            >
              <Ionicons name="home" size={14} color={view === "home" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "home" && styles.viewBtnTextActive]}>
                Home
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-submissions"
              style={[styles.viewBtn, view === "submissions" && styles.viewBtnActive]}
              onPress={() => setView("submissions")}
            >
              <Ionicons name="list" size={14} color={view === "submissions" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "submissions" && styles.viewBtnTextActive]}>
                Submissions
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-dealers"
              style={[styles.viewBtn, view === "dealers" && styles.viewBtnActive]}
              onPress={() => setView("dealers")}
            >
              <Ionicons name="people" size={14} color={view === "dealers" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "dealers" && styles.viewBtnTextActive]}>
                Dealers
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-billing"
              style={[styles.viewBtn, view === "billing" && styles.viewBtnActive]}
              onPress={() => setView("billing")}
            >
              <Ionicons name="cash" size={14} color={view === "billing" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "billing" && styles.viewBtnTextActive]}>
                Billing
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-rewards"
              style={[styles.viewBtn, view === "rewards" && styles.viewBtnActive]}
              onPress={() => setView("rewards")}
            >
              <Ionicons name="gift" size={14} color={view === "rewards" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "rewards" && styles.viewBtnTextActive]}>
                Rewards
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-ads"
              style={[styles.viewBtn, view === "ads" && styles.viewBtnActive]}
              onPress={() => setView("ads")}
            >
              <Ionicons name="megaphone" size={14} color={view === "ads" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "ads" && styles.viewBtnTextActive]}>
                Advertising
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-catalogue"
              style={[styles.viewBtn, view === "catalogue" && styles.viewBtnActive]}
              onPress={() => setView("catalogue")}
            >
              <Ionicons name="car-sport" size={14} color={view === "catalogue" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "catalogue" && styles.viewBtnTextActive]}>
                Catalogue
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-partner-api"
              style={[styles.viewBtn, view === "partner-api" && styles.viewBtnActive]}
              onPress={() => setView("partner-api")}
            >
              <Ionicons name="git-network" size={14} color={view === "partner-api" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "partner-api" && styles.viewBtnTextActive]}>
                Partner API
              </Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.topbarRight}>
          <Text testID="cockpit-home-date-topbar" style={styles.topbarDate}>{todayLabel}</Text>
          <View testID="cockpit-home-avatar" style={styles.topbarAvatar}>
            <Text style={styles.topbarAvatarText}>{avatarInitials}</Text>
          </View>
          <TouchableOpacity testID="admin-logout" style={styles.iconBtn} onPress={onLogout} accessibilityRole="button" accessibilityLabel="Log out">
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          </TouchableOpacity>
        </View>
      </View>

      {view === "home" ? (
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
                <Ionicons name="card-outline" size={14} color="#111111" />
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


      ) : view === "billing" ? (
        <View style={{ flex: 1 }}>
          {/* Admin billing = the new deposits / invoices / payments
              cockpit (Aug 2026). The historical BillingScreen still
              renders inside the dealer app for read-only usage stats. */}
          <AdminBillingCockpit />
        </View>
      ) : view === "dealers" ? (
        <View style={{ flex: 1 }}>
          <DealersScreen />
        </View>
      ) : view === "rewards" ? (
        <View style={{ flex: 1 }}>
          <AdminRewardsScreen />
        </View>
      ) : view === "ads" ? (
        <View style={{ flex: 1 }}>
          <AdminAdvertisingScreen />
        </View>
      ) : view === "catalogue" ? (
        <View style={{ flex: 1 }}>
          <AdminCatalogueScreen />
        </View>
      ) : view === "partner-api" ? (
        <View style={{ flex: 1 }}>
          <AdminPartnerApiScreen />
        </View>
      ) : (
      <View style={styles.body}>
        {/* Left: list */}
        <View style={[styles.leftPane, { width: Math.max(360, Math.min(480, width * 0.32)) }]}>
          <View style={styles.filterRow}>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={14} color={colors.textSecondary} />
              <TextInput
                testID="admin-search-input"
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search ref / make / dealer..."
                placeholderTextColor={colors.textDisabled}
              />
            </View>
          </View>
          <View style={styles.chipsRow}>
            {(["incoming", "priced", "archived"] as Bucket[]).map((b) => {
              const active = bucket === b;
              const label = b === "incoming" ? "Incoming" : b === "priced" ? "Priced" : "Archived";
              const n = counts[b] || 0;
              return (
                <TouchableOpacity
                  key={b}
                  testID={`admin-filter-${b}`}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setBucket(b)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {label.toUpperCase()}
                  </Text>
                  <View style={[styles.chipBadge, active && styles.chipBadgeActive]}>
                    <Text style={[styles.chipBadgeText, active && styles.chipBadgeTextActive]}>
                      {n}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {loading ? (
            <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} />
          ) : filtered.length === 0 ? (
            <Text style={styles.emptyList}>
              {bucket === "archived"
                ? "Archive is empty — vehicles submitted over 30 days ago will land here"
                : bucket === "priced"
                ? "Nothing priced in the last 30 days"
                : "No incoming submissions"}
            </Text>
          ) : (
            <ScrollView>
              {filtered.map((s) => {
                const active = s.id === selectedId;
                return (
                  <TouchableOpacity
                    key={s.id}
                    testID={`admin-row-${s.id}`}
                    style={[styles.row, active && styles.rowActive]}
                    onPress={() => setSelectedId(s.id)}
                  >
                    <View style={styles.rowBody}>
                      {/* Front photo thumbnail on the left for quick visual identification. */}
                      <View style={styles.rowThumb}>
                        {s.front_photo ? (
                          <Image source={{ uri: s.front_photo }} style={styles.rowThumbImg} resizeMode="cover" />
                        ) : (
                          <Ionicons name="car-outline" size={22} color={colors.textDisabled} />
                        )}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.rowHeader}>
                          <Text style={styles.rowRef}>{s.reference ?? "—"}</Text>
                          <View
                            style={[
                              styles.rowBadge,
                              {
                                backgroundColor:
                                  s.status === "priced"
                                    ? colors.success + "22"
                                    : s.status === "declined"
                                    ? colors.danger + "22"
                                    : colors.warning + "22",
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.rowBadgeText,
                                {
                                  color:
                                    s.status === "priced"
                                      ? colors.success
                                      : s.status === "declined"
                                      ? colors.danger
                                      : colors.warning,
                                },
                              ]}
                            >
                              {s.status === "declined" ? "NO OFFER" : s.status.toUpperCase()}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.rowTitle} numberOfLines={2}>
                          {s.year} {s.make_name} {s.derivative_name || s.model_name}
                          {(() => {
                            const mm = _resolveSubMmCode(s);
                            return mm ? `  ·  MM ${mm}` : "";
                          })()}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {s.mileage.toLocaleString()} km · {s.colour}
                        </Text>
                        <Text style={styles.rowDealer} numberOfLines={1}>
                          {s.dealer_name} — {s.company_name}
                        </Text>
                        {s.unseen ? (
                          <View style={styles.rowUnseenPill}>
                            <Ionicons name="eye-off" size={10} color="#B3261E" />
                            <Text style={styles.rowUnseenPillText}>UNSEEN · SUBJECT TO VIEW</Text>
                          </View>
                        ) : null}
                        {s.price !== null && s.price !== undefined ? (
                          <Text style={styles.rowPrice}>R {s.price.toLocaleString()}</Text>
                        ) : null}
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* Right: detail */}
        <View style={styles.rightPane}>
          {!selected ? (
            <View style={styles.detailEmpty}>
              <Ionicons name="car-outline" size={64} color={colors.textDisabled} />
              <Text style={styles.detailEmptyText}>Select a submission on the left</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.detailScroll}>
              {/* Batch B.5: 65/35 wrapper — on wide web the content splits
                  into a left column + sticky right rail. On narrow web +
                  native the wrapper collapses (undefined style) and the
                  layout falls back to the original single-column flow. */}
              <View style={isWideGrid ? styles.subDetailGrid : undefined}>
              <View style={isWideGrid ? styles.subDetailLeftCol : undefined}>
              {/* Dealer branding banner — cover photo + circular
                  profile pic + submitter name + dealership. Rendered
                  above the unseen banner so it's the first thing the
                  admin sees when pricing a vehicle. */}
              {selected.submitter_cover_photo || selected.submitter_profile_pic || selected.submitted_by_name ? (
                <View style={styles.adminDealerBanner} testID="admin-dealer-banner">
                  <View style={styles.adminDealerBannerCover}>
                    {selected.submitter_cover_photo ? (
                      <Image
                        source={{ uri: selected.submitter_cover_photo }}
                        style={{ width: "100%", height: "100%" }}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={styles.adminDealerBannerCoverEmpty}>
                        <Ionicons name="business-outline" size={22} color={colors.textDisabled} />
                      </View>
                    )}
                  </View>
                  <View style={styles.adminDealerAvatarWrap}>
                    {selected.submitter_profile_pic ? (
                      <Image
                        source={{ uri: selected.submitter_profile_pic }}
                        style={styles.adminDealerAvatar}
                      />
                    ) : (
                      <View style={styles.adminDealerAvatarFallback}>
                        <Ionicons name="person" size={20} color={colors.primary} />
                      </View>
                    )}
                  </View>
                  <View style={styles.adminDealerBody}>
                    {selected.submitted_by_name ? (
                      <Text style={styles.adminDealerName} numberOfLines={1}>
                        {selected.submitted_by_name}
                        {selected.submitted_by_job_title ? (
                          <Text style={styles.adminDealerJob}> · {selected.submitted_by_job_title}</Text>
                        ) : null}
                      </Text>
                    ) : null}
                    {selected.company_name ? (
                      <View style={styles.adminDealerCompanyRow}>
                        <Ionicons name="briefcase-outline" size={11} color={colors.textSecondary} />
                        <Text style={styles.adminDealerCompany} numberOfLines={1}>
                          {selected.company_name}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              ) : null}

              {/* Dealer — moved up here (right below the cover) so the
                  admin sees who submitted the vehicle and can WhatsApp
                  the dealer BEFORE they scroll through details. */}
              <View style={styles.dealerBox}>
                <Text style={styles.boxTitle}>SUBMITTED BY</Text>
                <View style={styles.dealerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.dealerName}>{selected.dealer_name}</Text>
                    <Text style={styles.dealerMeta}>{selected.company_name}</Text>
                    <Text style={styles.dealerMeta}>{selected.dealer_email}</Text>
                    {selected.dealer_phone ? (
                      <Text style={styles.dealerMeta}>{selected.dealer_phone}</Text>
                    ) : null}
                  </View>
                  {selected.dealer_phone ? (
                    <TouchableOpacity
                      testID="admin-whatsapp-button"
                      style={styles.whatsappBtn}
                      onPress={() => {
                        const url = buildWhatsappUrl(
                          selected.dealer_phone!,
                          buildDealerMessage({
                            dealerFirstName: selected.dealer_first_name,
                            reference: selected.reference,
                            year: selected.year,
                            make: selected.make_name,
                            model: selected.model_name,
                            derivative: selected.derivative_name,
                            price: selected.price,
                            priceNotes: selected.price_notes,
                          })
                        );
                        // @ts-ignore web-only
                        window.open(url, "_blank");
                      }}
                    >
                      <Ionicons name="logo-whatsapp" size={18} color="#25D366" />
                      <Text style={styles.whatsappBtnText}>WhatsApp</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>

              {selected.unseen ? (
                <View style={styles.detailUnseenBanner} testID="admin-unseen-banner">
                  <Ionicons name="eye-off" size={20} color="#B3261E" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.detailUnseenTitle}>
                      Vehicle Unseen — Subject to View & Less to Spend
                    </Text>
                    <Text style={styles.detailUnseenHint}>
                      Desktop valuation. Dealer has NOT physically inspected the vehicle. Price this cautiously.
                    </Text>
                  </View>
                </View>
              ) : null}
              <View style={styles.detailHeader}>
                <View style={styles.adminHeroTitle}>
                  <View style={styles.adminHeroAccent} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.detailRef}>{selected.reference ?? "—"}</Text>
                    {/* Hero title — MAKE + DERIVATIVE (model line dropped
                        because the derivative already embeds the model). */}
                    <Text style={styles.adminHeroBrand} numberOfLines={1}>
                      {selected.make_name}
                    </Text>
                    <Text style={styles.adminHeroDerivative} numberOfLines={2}>
                      {selected.derivative_name}
                    </Text>
                    <Text style={styles.adminHeroMeta}>
                      {selected.year}
                      {typeof selected.mileage === "number"
                        ? `  ·  ${selected.mileage.toLocaleString("en-ZA")} km`
                        : ""}
                    </Text>
                    {/* Inline "Submitted by" pill removed — the full
                        SUBMITTED BY card with WhatsApp now sits above,
                        immediately below the dealer branding banner. */}
                  </View>
                </View>
                <TouchableOpacity
                  testID="admin-delete-button"
                  style={styles.deleteBtn}
                  onPress={handleDelete}
                  disabled={deleting}
                >
                  {deleting ? (
                    <ActivityIndicator size="small" color={colors.danger} />
                  ) : (
                    <>
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                      <Text style={styles.deleteBtnText}>Delete</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>

              {/* VIN-match compare CTA — pulsing red banner directly
                  below the hero row so the admin can't miss it when
                  the same VIN has been valued before. Auto-hidden if
                  there are no prior matches. */}
              {vinMatches.length > 0 ? (
                <Animated.View
                  style={[
                    styles.vinCompareBanner,
                    { transform: [{ scale: vinPulseScale }], opacity: vinPulseOpacity },
                  ]}
                >
                  <TouchableOpacity
                    testID="vin-compare-open-chip"
                    style={styles.vinCompareBannerInner}
                    onPress={() => setVinCompareOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel={`Compare with ${vinMatches.length} previous submission${vinMatches.length === 1 ? "" : "s"}`}
                  >
                    <View style={styles.vinCompareBannerDot} />
                    <Ionicons name="git-compare" size={18} color="#fff" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.vinCompareBannerTitle}>
                        Previous submission found on this VIN
                      </Text>
                      <Text style={styles.vinCompareBannerSub}>
                        {vinMatches.length} prior valuation{vinMatches.length === 1 ? "" : "s"} · Tap to compare side-by-side
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color="#fff" />
                  </TouchableOpacity>
                </Animated.View>
              ) : null}

              {/* Vehicle Details — vertical spec list, easy to scan top-to-bottom */}
              <Text style={styles.groupTitle}>Vehicle Details</Text>
              <View style={styles.detailsList}>
                <DetailRow label="Year Registered" value={String(selected.year_registered ?? selected.year)} />
                <DetailRow label="Make" value={selected.make_name} />
                <DetailRow label="Model" value={selected.model_name} />
                <DetailRow label="Derivative" value={selected.derivative_name} />
                <DetailRow label="Mileage" value={`${selected.mileage.toLocaleString()} km`} />
                <DetailRow label="Transmission" value={selected.transmission ?? "—"} />
                <DetailRow label="Fuel Type" value={selected.fuel_type ?? "—"} />
                <DetailRow label="Colour" value={selected.colour} />
                <DetailRow label="Rim Size" value={selected.rim_size ? `${selected.rim_size}″` : "—"} />
                {selected.variant_manufacture_range && selected.variant_manufacture_range.min && selected.variant_manufacture_range.max ? (
                  <DetailRow
                    label="Model Year Run"
                    value={
                      selected.variant_manufacture_range.min === selected.variant_manufacture_range.max
                        ? String(selected.variant_manufacture_range.min)
                        : `${selected.variant_manufacture_range.min} – ${selected.variant_manufacture_range.max}`
                    }
                  />
                ) : null}
                <DetailRow label="Year of Production" value={String(selected.year_of_production ?? selected.year)} last />
              </View>

              {/* Condition detail — 4 pillars for new submissions, legacy 3 fallback.
                  HIDDEN when the submission is flagged as `unseen` — no
                  physical inspection was performed, so ratings are
                  meaningless. The red banner at the top of the pane
                  already tells the admin to price cautiously. */}
              {!selected.unseen ? (
              <>
              <Text style={styles.groupTitle}>Condition</Text>
              <View style={styles.detailsList}>
                {typeof selected.mechanical_condition === "number" ? (
                  <>
                    <DetailRow label="Mechanical Health" value={`${selected.mechanical_condition} / 10`} />
                    <DetailRow label="Cosmetic Appearance" value={`${selected.cosmetic_condition} / 10`} />
                    <DetailRow label="Interior Condition" value={`${selected.interior_condition} / 10`} />
                    <DetailRow label="General Condition" value={`${selected.history_condition} / 10`} />
                  </>
                ) : (
                  <>
                    <DetailRow label="Exterior" value={selected.exterior_condition ? `${selected.exterior_condition} / 10` : "—"} />
                    <DetailRow label="Interior" value={selected.interior_condition ? `${selected.interior_condition} / 10` : "—"} />
                    <DetailRow label="Tyres" value={selected.tyre_condition ? `${selected.tyre_condition} / 10` : "—"} />
                  </>
                )}
                <DetailRow
                  label="Previous Accident Damage"
                  value={selected.accident_damage ? "Yes" : "None"}
                  color={selected.accident_damage ? colors.danger : colors.text}
                />
                {selected.accident_damage && selected.accident_damage_types && selected.accident_damage_types.length > 0 ? (
                  <DetailRow
                    label="Damage Types"
                    value={selected.accident_damage_types.join(", ")}
                    color={colors.danger}
                  />
                ) : null}
                <DetailRow
                  label="Paint Evidence"
                  value={selected.paint_evidence ? "Yes" : "No"}
                  color={selected.paint_evidence ? colors.danger : colors.text}
                  last={!(selected.paint_evidence && selected.paint_quality)}
                />
                {selected.paint_evidence && selected.paint_quality ? (
                  <DetailRow label="Paint Repair Quality" value={selected.paint_quality} last />
                ) : null}
              </View>
              </>
              ) : null}
              {/* --- end !unseen: Condition + Damage + Paint --- */}

              {/* Service history — hidden when the submission is flagged as unseen. */}
              {!selected.unseen && selected.service_history ? (
                <>
                  <Text style={styles.groupTitle}>Service History</Text>
                  <View style={styles.detailsList}>
                    <DetailRow label="History" value={selected.service_history} />
                    <DetailRow
                      label="Last Service"
                      value={
                        selected.last_service_date && selected.last_service_date !== "TBC"
                          ? selected.last_service_date
                          : "TBC"
                      }
                    />
                    <DetailRow
                      label="Service Mileage"
                      value={
                        selected.last_service_mileage
                          ? `${selected.last_service_mileage.toLocaleString()} km`
                          : "TBC"
                      }
                    />
                    {(() => {
                      // Derived "gap since last service" — mirrors the dealer
                      // valuation view. Amber >12m or >15,000 km; red >24m or
                      // >30,000 km.
                      const gap = computeServiceGap(
                        selected.last_service_date,
                        selected.last_service_mileage,
                        selected.mileage,
                      );
                      if (gap.monthsAgo == null && gap.kmSince == null) return null;
                      const timeColour =
                        gap.monthsAgo != null && gap.monthsAgo >= 24
                          ? colors.danger
                          : gap.monthsAgo != null && gap.monthsAgo >= 12
                          ? colors.warning
                          : colors.success;
                      const kmColour =
                        gap.kmSince != null && gap.kmSince >= 30000
                          ? colors.danger
                          : gap.kmSince != null && gap.kmSince >= 15000
                          ? colors.warning
                          : colors.success;
                      return (
                        <>
                          <DetailRow
                            label="Time Since Service"
                            value={gap.monthsAgo != null ? formatMonthsAgo(gap.monthsAgo) : "—"}
                            color={timeColour}
                          />
                          <DetailRow
                            label="Mileage Since Service"
                            value={gap.kmSince != null ? formatKm(gap.kmSince) : "—"}
                            color={kmColour}
                            last
                          />
                        </>
                      );
                    })()}
                  </View>
                </>
              ) : null}

              {/* Warranty & Maintenance Plan — dealer answer at valuation. */}
              {!selected.unseen && (selected.factory_warranty_status || selected.maintenance_plan_status || selected.factory_warranty !== undefined) ? (
                <>
                  <Text style={styles.groupTitle}>Warranty &amp; Maintenance Plan</Text>
                  <View style={styles.detailsList}>
                    {(() => {
                      const fwStatus = selected.factory_warranty_status
                        || (selected.factory_warranty === true ? "active" : selected.factory_warranty === false ? "expired" : null);
                      const label = (v: string | null | undefined) =>
                        v === "active" ? "Active" : v === "expired" ? "Expired" : "Not answered";
                      const colour = (v: string | null | undefined) =>
                        v === "active" ? colors.success : v === "expired" ? colors.danger : colors.textSecondary;
                      return (
                        <>
                          <DetailRow
                            label="Factory Warranty"
                            value={label(fwStatus)}
                            color={colour(fwStatus)}
                          />
                          <DetailRow
                            label="Maintenance Plan"
                            value={label(selected.maintenance_plan_status)}
                            color={colour(selected.maintenance_plan_status)}
                            last
                          />
                        </>
                      );
                    })()}
                  </View>
                </>
              ) : null}

              {/* Reconditioning */}
              {!selected.unseen && selected.reconditioning_items && selected.reconditioning_items.length > 0 ? (
                <>
                  <Text style={styles.groupTitle}>Reconditioning Estimate</Text>
                  <View style={styles.detailsList}>
                    {selected.reconditioning_items.map((r: any, i) => {
                      const photos: string[] = Array.isArray(r?.photos) && r.photos.length > 0
                        ? r.photos.filter((x: any) => typeof x === "string" && x)
                        : r?.photo
                          ? [r.photo]
                          : [];
                      const heading = r?.category || r?.label || "Reconditioning";
                      return (
                        <View key={i} style={styles.adminReconCard}>
                          <View style={styles.adminReconHeadRow}>
                            <Text style={[styles.detailRowLabel, { flex: 1 }]}>{heading}</Text>
                            <Text style={[styles.detailRowValue, { fontFamily: fonts.mono }]}>
                              R {r.amount_zar.toLocaleString()}
                            </Text>
                          </View>
                          {photos.length > 0 ? (
                            <View style={styles.adminReconPhotoStrip}>
                              {photos.map((uri, pIdx) => (
                                <TouchableOpacity
                                  key={pIdx}
                                  onPress={() => {
                                    const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                                    if (idx >= 0) setCarouselIdx(idx);
                                  }}
                                  style={styles.reconThumbWrap}
                                  testID={`admin-recon-thumb-${i}-${pIdx}`}
                                >
                                  <Image source={{ uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                    <View style={styles.reconTotalRow}>
                      <Text style={styles.detailRowLabel}>Total</Text>
                      <Text style={styles.reconTotal}>
                        R{" "}
                        {(selected.reconditioning_total_zar ??
                          selected.reconditioning_items.reduce(
                            (s, x) => s + (x.amount_zar || 0),
                            0
                          )
                        ).toLocaleString()}
                      </Text>
                    </View>
                  </View>
                </>
              ) : null}

              {/* Identity */}
              <Text style={styles.groupTitle}>Identity</Text>
              <View style={styles.detailsList}>
                <DetailRow label="VIN" value={selected.vin || "TBC"} mono />
                <DetailRow label="Engine No" value={selected.engine_number || "TBC"} mono last />
              </View>

              {/* Photos */}
              <Text style={styles.groupTitle}>Photos <Text style={styles.groupHint}>· tap to expand</Text></Text>
              <View style={styles.photoRow}>
                {PHOTO_ORDER.map((p) => {
                  const uri = resolvePhoto(selected.photos, p.key, p.fallback);
                  return uri ? (
                    <TouchableOpacity
                      key={p.key}
                      style={styles.photo}
                      testID={`admin-photo-${p.key}`}
                      onPress={() => {
                        const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                        if (idx >= 0) setCarouselIdx(idx);
                      }}
                    >
                      <Image source={{ uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                      <View style={styles.photoBadge}>
                        <Text style={styles.photoBadgeText}>{p.label.toUpperCase()}</Text>
                        <Ionicons name="expand-outline" size={12} color="#fff" />
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <View key={p.key} style={[styles.photo, styles.photoPlaceholder]}>
                      <Ionicons name="image-outline" size={20} color={colors.textDisabled} />
                      <Text style={styles.photoLabelDim}>{p.label.toUpperCase()}</Text>
                    </View>
                  );
                })}
              </View>

              {/* Overall condition hero — under Photos, tap to open the guide. */}
              {averageRating !== null ? (
                <TouchableOpacity
                  testID="admin-avg-rating-hero"
                  activeOpacity={0.9}
                  onPress={() => setConditionInfoOpen(true)}
                  style={styles.heroBox}
                >
                  <View style={{ flex: 1 }}>
                    <View style={styles.heroTopRow}>
                      <Text style={styles.heroLabel}>OVERALL CONDITION</Text>
                      <View style={styles.heroInfoBtn}>
                        <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
                        <Text style={styles.heroInfoText}>Guide</Text>
                      </View>
                    </View>
                    <View style={styles.heroRow}>
                      <Text style={styles.heroValue}>{averageRating.toFixed(1)}</Text>
                      <Text style={styles.heroOutOf}>/ 10</Text>
                    </View>
                    <View style={styles.heroBar}>
                      <View style={[styles.heroBarFill, { width: `${(averageRating / 10) * 100}%` }]} />
                    </View>
                  </View>
                  <View style={styles.heroBreakdown}>
                    {typeof selected.mechanical_condition === "number" ? (
                      <>
                        <HeroPill label="MECH" value={selected.mechanical_condition} />
                        <HeroPill label="COSM" value={selected.cosmetic_condition} />
                        <HeroPill label="INT" value={selected.interior_condition} />
                        <HeroPill label="GEN" value={selected.history_condition} />
                      </>
                    ) : (
                      <>
                        <HeroPill label="EXT" value={selected.exterior_condition} />
                        <HeroPill label="INT" value={selected.interior_condition} />
                        <HeroPill label="TYRES" value={selected.tyre_condition} />
                      </>
                    )}
                  </View>
                </TouchableOpacity>
              ) : null}

              {/* Dealer */}
              {/* SUBMITTED BY block moved to the very top of the detail scroll,
                  right below the dealer branding banner, so the admin can see
                  contact info + WhatsApp before scrolling. */}

              {/* Pricing — initial-offer input for un-priced submissions,
                  OR a current-price readout + "Update Price" button once
                  the vehicle has been priced. Update flow enforces a
                  mandatory rationale comment (logged to price_history).
                  MOVED to the very bottom of the detail scroll — see the
                  PRICE OFFER block near </ScrollView>. */}

              {/* Market analysis */}
              <View style={styles.analysisBox}>
                <View style={styles.priceBoxHeader}>
                  <Text style={styles.boxTitle}>AI MARKET ANALYSIS</Text>
                  <TouchableOpacity
                    testID="admin-analyse-button"
                    style={[styles.analyseBtn, analysing && { opacity: 0.6 }]}
                    onPress={handleAnalyse}
                    disabled={analysing}
                  >
                    {analysing ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : (
                      <>
                        <Ionicons name="sparkles" size={13} color={colors.primary} />
                        <Text style={styles.analyseBtnText}>
                          {selected.market_analysis ? "REFRESH" : "ANALYSE"}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>

                {selected.market_analysis?.analysis ? (
                  <>
                    {selected.market_analysis.analysis.estimated_market_range_zar ? (
                      <View style={styles.rangeBox}>
                        {(["low", "typical", "high"] as const).map((k, i) => (
                          <View
                            key={k}
                            style={[
                              styles.rangeCell,
                              i === 1 && { backgroundColor: colors.accent + "18" },
                            ]}
                          >
                            <Text style={styles.rangeLabel}>{k.toUpperCase()}</Text>
                            <Text
                              style={[
                                styles.rangeValue,
                                i === 1 && { color: colors.accent },
                              ]}
                            >
                              R{" "}
                              {selected.market_analysis!.analysis.estimated_market_range_zar![
                                k
                              ].toLocaleString()}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                    <View style={styles.tradeSplit}>
                      {selected.market_analysis.analysis.trade_price_estimate_zar ? (
                        <View style={styles.tradeCell}>
                          <Text style={styles.rangeLabel}>TRADE</Text>
                          <Text style={[styles.rangeValue, { color: colors.success }]}>
                            R{" "}
                            {selected.market_analysis.analysis.trade_price_estimate_zar.toLocaleString()}
                          </Text>
                        </View>
                      ) : null}
                      {selected.market_analysis.analysis.retail_price_estimate_zar ? (
                        <View style={styles.tradeCell}>
                          <Text style={styles.rangeLabel}>RETAIL</Text>
                          <Text style={[styles.rangeValue, { color: colors.success }]}>
                            R{" "}
                            {selected.market_analysis.analysis.retail_price_estimate_zar.toLocaleString()}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    {selected.market_analysis.analysis.listings_summary ? (
                      <Text style={styles.summary}>
                        {selected.market_analysis.analysis.listings_summary}
                      </Text>
                    ) : null}
                    {selected.market_analysis.analysis.key_factors?.length ? (
                      <View style={{ marginTop: spacing.sm, gap: 4 }}>
                        <Text style={styles.factorTitle}>KEY FACTORS</Text>
                        {selected.market_analysis.analysis.key_factors.map((f, i) => (
                          <View key={i} style={styles.factorRow}>
                            <Ionicons name="checkmark-circle" size={13} color={colors.primary} />
                            <Text style={styles.factorText}>{f}</Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                    {selected.market_analysis.analysis.disclaimer ? (
                      <Text style={styles.disclaimer}>
                        {selected.market_analysis.analysis.disclaimer}
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <Text style={styles.analysisEmpty}>
                    Click ANALYSE for a GPT-5.2 market overview comparing typical listings on
                    autotrader.co.za and cars.co.za.
                  </Text>
                )}
              </View>

              {/* Tyre Replacement Estimate */}
              <View style={styles.analysisBox}>
                <View style={styles.analysisHeader}>
                  <Text style={styles.boxTitle}>TYRE REPLACEMENT ESTIMATE</Text>
                  <TouchableOpacity
                    testID="admin-tyre-estimate-button"
                    style={[styles.analyseBtn, estimatingTyres && { opacity: 0.6 }]}
                    onPress={handleTyreEstimate}
                    disabled={estimatingTyres}
                  >
                    {estimatingTyres ? (
                      <ActivityIndicator color={colors.primary} size="small" />
                    ) : (
                      <>
                        <Ionicons name="disc-outline" size={14} color={colors.primary} />
                        <Text style={styles.analyseBtnText}>
                          {selected.tyre_estimate ? "REFRESH" : "ESTIMATE"}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>

                {selected.tyre_estimate?.estimate ? (
                  <>
                    <View style={styles.tyreHeaderRow}>
                      <View style={styles.tyreSpecBadge}>
                        <Ionicons name="disc" size={14} color="#fff" />
                        <Text style={styles.tyreSpecText}>
                          {selected.tyre_estimate.estimate.tyre_spec ?? "—"}
                        </Text>
                      </View>
                      {selected.rim_size ? (
                        <Text style={styles.tyreRimText}>Rim: {selected.rim_size}″</Text>
                      ) : null}
                    </View>

                    {selected.tyre_estimate.estimate.total_replacement_estimate_zar ? (
                      <View style={styles.tyreTotalBox}>
                        <Text style={styles.tyreTotalLabel}>Total 4-tyre replacement</Text>
                        <Text style={styles.tyreTotalValue}>
                          R {selected.tyre_estimate.estimate.total_replacement_estimate_zar.toLocaleString()}
                        </Text>
                      </View>
                    ) : null}

                    {selected.tyre_estimate.estimate.set_of_four_zar ? (
                      <View style={styles.rangeBox}>
                        <View style={styles.rangeCell}>
                          <Text style={styles.rangeLabel}>SET LOW</Text>
                          <Text style={styles.rangeValue}>
                            R {selected.tyre_estimate.estimate.set_of_four_zar.low.toLocaleString()}
                          </Text>
                        </View>
                        <View style={[styles.rangeCell, { backgroundColor: colors.accent + "18" }]}>
                          <Text style={styles.rangeLabel}>TYPICAL</Text>
                          <Text style={[styles.rangeValue, { color: colors.accent }]}>
                            R {selected.tyre_estimate.estimate.set_of_four_zar.typical.toLocaleString()}
                          </Text>
                        </View>
                        <View style={styles.rangeCell}>
                          <Text style={styles.rangeLabel}>SET HIGH</Text>
                          <Text style={styles.rangeValue}>
                            R {selected.tyre_estimate.estimate.set_of_four_zar.high.toLocaleString()}
                          </Text>
                        </View>
                      </View>
                    ) : null}

                    <View style={styles.tradeSplit}>
                      {selected.tyre_estimate.estimate.per_tyre_range_zar ? (
                        <View style={styles.tradeCell}>
                          <Text style={styles.rangeLabel}>PER TYRE</Text>
                          <Text style={styles.rangeValue}>
                            R {selected.tyre_estimate.estimate.per_tyre_range_zar.typical.toLocaleString()}
                          </Text>
                        </View>
                      ) : null}
                      {selected.tyre_estimate.estimate.fitment_and_balance_zar ? (
                        <View style={styles.tradeCell}>
                          <Text style={styles.rangeLabel}>FITMENT & BALANCE</Text>
                          <Text style={styles.rangeValue}>
                            R {selected.tyre_estimate.estimate.fitment_and_balance_zar.toLocaleString()}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    {selected.tyre_estimate.estimate.recommended_brands?.length ? (
                      <View style={{ marginTop: spacing.sm, gap: 4 }}>
                        <Text style={styles.factorTitle}>RECOMMENDED BRANDS</Text>
                        {selected.tyre_estimate.estimate.recommended_brands.map((b, i) => (
                          <View key={i} style={styles.factorRow}>
                            <Ionicons name="checkmark-circle" size={13} color={colors.primary} />
                            <Text style={styles.factorText}>{b}</Text>
                          </View>
                        ))}
                      </View>
                    ) : null}

                    {selected.tyre_estimate.estimate.notes ? (
                      <Text style={styles.summary}>{selected.tyre_estimate.estimate.notes}</Text>
                    ) : null}

                    {selected.tyre_estimate.estimate.raw ? (
                      <Text style={styles.summary}>{selected.tyre_estimate.estimate.raw}</Text>
                    ) : null}

                    {selected.tyre_estimate.estimate.disclaimer ? (
                      <Text style={styles.disclaimer}>
                        {selected.tyre_estimate.estimate.disclaimer}
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <Text style={styles.analysisEmpty}>
                    Click ESTIMATE for a GPT-5.2 tyre-replacement price using this vehicle&apos;s
                    OEM tyre spec and current SA aftermarket pricing.
                  </Text>
                )}
              </View>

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
                <Text style={styles.boxTitle}>COMPARE LIVE LISTINGS</Text>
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
                  <Text style={styles.boxTitle}>FACTORY FITTED VEHICLE OPTIONS</Text>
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
                  <Text style={styles.boxTitle}>FACTORY FITTED VEHICLE OPTIONS</Text>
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
                  <Text style={styles.boxTitle}>VIN-LINKED REPORTS</Text>
                  {selected.report_orders.map((r) => (
                    <View key={r.id} style={styles.reportRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.reportName}>{r.name || formatReportName(r.type)}</Text>
                        <Text style={styles.reportMeta}>
                          {r.ordered_at ? `Ordered ${new Date(r.ordered_at).toLocaleString("en-ZA")}` : ""}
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
                    </View>
                  ))}
                </View>
              ) : null}

              {/* ================= ACCIDENT / CLAIM HISTORY (Kredo VIN) ================= */}
              {selected.kredo_vin_history?.status === "ok" ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>ACCIDENT / CLAIM HISTORY</Text>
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
                      Fetched {new Date(selected.kredo_vin_history.fetched_at).toLocaleString("en-ZA")}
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
                  <Text style={styles.boxTitle}>LICENSE DISK DATA</Text>
                  {(() => {
                    const info = decodeLicenseDisk(selected.license_disk_data!);
                    const rows: [string, string | undefined][] = [
                      ["Licence No", info.licenceNo],
                      ["Register No", info.vehicleRegisterNo],
                      ["Make", info.make],
                      ["Model", info.model],
                      ["Colour", info.colour],
                      ["Description", info.vehicleDescription],
                      ["VIN", info.vin],
                      ["Engine No", info.engineNo],
                      ["Date of Test", info.dateOfTest],
                      ["Expires", info.expiryDate],
                      ["Disc No", info.licenceDiscNo],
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
                      `Hi ${c.agent_name || "there"}, regarding your cover of R${c.price_zar.toLocaleString()} on ${selected?.reference || "our vehicle"} (${[selected?.make_name, selected?.derivative_name || selected?.model_name].filter(Boolean).join(" ")}).`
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
                            {new Date(c.created_at).toLocaleString("en-ZA")}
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
                      ? "DEAL DONE"
                      : outcome === "no_deal"
                        ? "NO DEAL DONE"
                        : "PENDING OUTCOME";
                  const outcomePillStyle =
                    outcome === "deal_done"
                      ? { backgroundColor: "#1F7A3A" }
                      : outcome === "no_deal"
                        ? { backgroundColor: "#5A5A5F" }
                        : { backgroundColor: "#B67900" };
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
                        <Text style={styles.boxTitle}>DEAL TRACKING</Text>
                        <View style={{ flex: 1 }} />
                        <View style={styles.dealReadPill}>
                          <Ionicons name="lock-closed" size={10} color={colors.textSecondary} />
                          <Text style={styles.dealReadPillText}>ADMIN VIEW</Text>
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
                              Bought on {new Date(d.purchased_at).toLocaleDateString("en-ZA")}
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
                                  Sold on {new Date(d.sold_at).toLocaleDateString("en-ZA")}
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
                              ? { borderColor: "#1F7A3A66", backgroundColor: "#1F7A3A1A" }
                              : { borderColor: "#B3261E66", backgroundColor: "#B3261E1A" },
                          ]}
                        >
                          <Text style={styles.dealAdminPnlLbl}>
                            {selected.deal_profit.profit_zar >= 0 ? "GROSS PROFIT" : "LOSS"}
                          </Text>
                          <Text
                            style={[
                              styles.dealAdminPnlVal,
                              { color: selected.deal_profit.profit_zar >= 0 ? "#1F7A3A" : "#B3261E" },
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

              {/* ================= MARKET VALUES (TU snapshot) ================= */}
              {/* Batch B.5: moved to the right rail on wide web.
                  On narrow web the right rail collapses and this card
                  is rendered at the end of the scroll by the fallback
                  render below. */}

              {/* ================= DEALER OFFER HISTORY ================= */}
              {/* Batch B.5: moved to the right rail on wide web. */}

              {/* ================= PRICE OFFER (bottom) ================= */}
              {/* Anchored at the bottom of the scroll so the admin has
                  reviewed vehicle details, condition, compares, and the
                  Kredo market values immediately above before committing
                  a number. */}
              {/* Batch B.5: on wide web, Price Offer + Offer History are
                  rendered inside the sticky right rail below. On narrow
                  web + native they stay in the main flow here. */}
              {!isWideGrid ? (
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
              ) : null}

              {/* ================= OFFER HISTORY ================= */}
              {!isWideGrid && selected.price_history && selected.price_history.length > 0 ? (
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
              </View>{/* /subDetailLeftCol */}

              {/* ================= RIGHT RAIL (wide web only) ================= */}
              {isWideGrid ? (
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
              ) : null}

              </View>{/* /subDetailGrid */}
            </ScrollView>
          )}
        </View>
      </View>
      )}
      <PhotoCarousel
        photos={carouselPhotos}
        initialIndex={carouselIdx ?? 0}
        visible={carouselIdx !== null}
        onClose={() => setCarouselIdx(null)}
      />

      {/* VIN history compare — read-only side-by-side of the current
          submission and any previous submission that shares the VIN. */}
      <VinHistoryCompareModal
        visible={vinCompareOpen}
        onClose={() => setVinCompareOpen(false)}
        current={selected as any}
        matches={vinMatches}
      />

      {/* Update-Price modal — REQUIRES a rationale comment so every
          price change is properly audit-logged in price_history. */}
      <Modal
        visible={priceUpdateOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPriceUpdateOpen(false)}
      >
        <Pressable
          style={styles.priceModalBackdrop}
          onPress={() => setPriceUpdateOpen(false)}
        >
          <Pressable style={styles.priceModalCard} onPress={(e) => e.stopPropagation()}>
            <View style={styles.priceModalHead}>
              <Ionicons name="create-outline" size={18} color={colors.text} />
              <Text style={styles.priceModalTitle}>Update Price Offer</Text>
              <TouchableOpacity
                onPress={() => setPriceUpdateOpen(false)}
                testID="price-update-close"
                style={{ marginLeft: "auto", padding: 4 }}
               accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {selected && selected.price != null ? (
              <View style={styles.priceModalCurrent}>
                <Text style={styles.priceModalCurrentLbl}>Current price</Text>
                <Text style={styles.priceModalCurrentVal}>
                  R {selected.price.toLocaleString("en-ZA")}
                </Text>
              </View>
            ) : null}

            <Text style={styles.priceModalLabel}>New price</Text>
            <View style={styles.priceInputWrap}>
              <Text style={styles.currencyLabel}>R</Text>
              <TextInput
                testID="price-update-new-price"
                style={styles.priceInput}
                value={priceUpdateInput}
                onChangeText={(t) => setPriceUpdateInput(formatMoneyInput(t))}
                placeholder="Enter new price"
                placeholderTextColor={colors.textDisabled}
                keyboardType="numeric"
                autoFocus
              />
            </View>

            <Text style={styles.priceModalLabel}>
              Reason for change <Text style={styles.priceModalRequired}>*</Text>
            </Text>
            <TextInput
              testID="price-update-comment"
              style={styles.priceModalComment}
              value={priceUpdateComment}
              onChangeText={setPriceUpdateComment}
              placeholder="e.g. Additional recon costs found on inspection; new market comps show softening; dealer negotiated up on their side, etc."
              placeholderTextColor={colors.textDisabled}
              multiline
              numberOfLines={3}
            />

            <Text style={styles.priceModalLabel}>Dealer notes (optional)</Text>
            <TextInput
              testID="price-update-notes"
              style={styles.priceModalNotes}
              value={priceUpdateNotes}
              onChangeText={setPriceUpdateNotes}
              placeholder="Public notes shown to the dealer with the revised offer"
              placeholderTextColor={colors.textDisabled}
              multiline
            />

            <View style={styles.priceModalActions}>
              <TouchableOpacity
                onPress={() => setPriceUpdateOpen(false)}
                style={styles.priceModalCancel}
                testID="price-update-cancel"
              >
                <Text style={styles.priceModalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handlePriceUpdate}
                disabled={priceSubmitting || priceUpdateComment.trim().length < 3}
                style={[
                  styles.priceModalSave,
                  (priceSubmitting || priceUpdateComment.trim().length < 3) && { opacity: 0.5 },
                ]}
                testID="price-update-save"
              >
                {priceSubmitting ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <Ionicons name="save-outline" size={16} color="#fff" />
                    <Text style={styles.priceModalSaveText}>SAVE UPDATE</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <ConditionRatingInfoModal
        visible={conditionInfoOpen}
        onClose={() => setConditionInfoOpen(false)}
      />
    </View>
  );
}

function HeroPill({ label, value }: { label: string; value?: number }) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.heroPill}>
      <Text style={styles.heroPillLabel}>{label}</Text>
      <Text style={styles.heroPillValue}>{value ? `${value}/10` : "—"}</Text>
    </View>
  );
}

function DetailRow({
  label,
  value,
  color,
  last,
  mono,
}: {
  label: string;
  value: string;
  color?: string;
  last?: boolean;
  mono?: boolean;
}) {
  const themeColors = useThemeColors();
  const styles = useMemo(() => makeStyles(themeColors), [themeColors]);
  return (
    <View style={[styles.detailRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.detailRowLabel}>{label}:</Text>
      <Text
        style={[
          styles.detailRowValue,
          mono && { fontFamily: fonts.mono, letterSpacing: 0.5 },
          color ? { color } : null,
        ]}
        numberOfLines={2}
      >
        {value}
      </Text>
    </View>
  );
}

function SpecCell(_props: { label: string; value: string; color?: string }) {
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const __SpecCellUnused = SpecCell;

// ---------------------------------------------------------------
// Admin cockpit "Home" charcoal palette — Batch A design refresh
// (approved 2026-01-29). These values are HARDCODED on purpose so
// the restyle is scoped to the home view and does not propagate
// into the dealer app, native app, narrow web, or any other admin
// sub-module (submissions / billing / dealers / rewards / ads /
// catalogue / partner-api) which continue to use the theme-driven
// `colors` palette.
// ---------------------------------------------------------------
const COCKPIT = {
  bg: "#151515",
  card: "#202020",
  cardElev: "#242424",
  border: "#3E3E3E",
  textPrimary: "#F6F6F4",
  textSecondary: "#B9B9B9",
  textMuted: "#8A8A8A",
};

const makeStyles = (colors: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  topbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    // Allow the topbar to wrap onto two rows when the viewport can't
    // fit the whole ribbon in one line — prevents the Export CSV /
    // logout controls from being clipped on smaller desktop widths.
    flexWrap: "wrap",
    rowGap: spacing.sm,
    columnGap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topbarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    // Wrap the module switcher onto a second row when it doesn't fit
    // beside the logo — keeps every module reachable at 1024-1280 widths.
    flexWrap: "wrap",
    rowGap: spacing.sm,
    flexShrink: 1,
  },
  topbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexWrap: "wrap",
    rowGap: spacing.sm,
  },
  logo: { width: 132, height: 46 },
  divider: { width: 1, height: 26, backgroundColor: colors.border },
  topbarSub: {
    color: colors.textSecondary,
    fontFamily: fonts.heading,
    letterSpacing: 2,
    fontSize: 11,
    textTransform: "uppercase",
    fontWeight: "700",
  },
  viewSwitch: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    overflow: "hidden",
    flexWrap: "wrap",
  },
  viewBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  // Batch D fix (2026-10-28): nav pill active-state anchored to the
  // COCKPIT ivory token (#F6F6F4) rather than colors.primary which the
  // theme palette resolves to pure white. Keeps the inverted-primary
  // pattern consistent with every retoned admin surface (A/C/D).
  viewBtnActive: { backgroundColor: COCKPIT.textPrimary, borderColor: COCKPIT.textPrimary },
  viewBtnText: { color: colors.text, fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  viewBtnTextActive: { color: "#111111", fontWeight: "800" },
  // ----------------- Cockpit Home landing view -----------------
  // Charcoal palette (Batch A — approved 2026-01-29). All values
  // below are hardcoded to the COCKPIT constants so the Home view
  // renders the new palette regardless of theme mode. Other admin
  // sub-modules remain theme-driven.
  homeWrap: {
    padding: spacing.xl,
    gap: spacing.lg,
    maxWidth: 1400,
    width: "100%",
    alignSelf: "center",
    backgroundColor: COCKPIT.bg,
  },
  homeHeader: { gap: 6 },
  homeTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  homeSubtitle: {
    color: COCKPIT.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },

  // --------------------------------------------------------------
  // Batch D — rebuilt Admin Home layout. All new keys below the
  // existing homeWrap / homeHeader / homeTitle / homeSubtitle so the
  // historical identifiers stay unchanged (they're still consumed by
  // the Submissions view and Billing-reserved blocks).
  // --------------------------------------------------------------
  topbarDate: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    marginRight: 4,
  },
  topbarAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: "center",
    justifyContent: "center",
  },
  topbarAvatarText: {
    color: COCKPIT.textPrimary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.4,
  },

  homeTitleRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.md,
    marginBottom: 4,
  },
  homeTitleRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  homeDateText: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    fontWeight: "500",
  },
  homeGhostBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
  },
  homeGhostBtnText: {
    color: COCKPIT.textPrimary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
  },

  homeKpiStrip: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeKpiTile: {
    flex: 1,
    minWidth: 220,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 6,
  },
  homeKpiIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.cardElev,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  homeKpiLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
  },
  homeKpiValue: {
    color: COCKPIT.textPrimary,
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.4,
    marginTop: 2,
  },
  homeKpiSub: {
    color: COCKPIT.textMuted,
    fontSize: 12,
    marginTop: 2,
  },

  homeSectionHead: { marginTop: 2, marginBottom: -4 },
  homeSectionTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: 0.2,
  },

  homeTilesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
  },
  homeQuickTile: {
    flexGrow: 1,
    flexBasis: "22%",
    minWidth: 240,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 14,
    paddingHorizontal: spacing.md,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
  },
  homeQuickIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.cardElev,
    alignItems: "center",
    justifyContent: "center",
  },
  homeQuickLabel: {
    color: COCKPIT.textPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  homeQuickSub: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    marginTop: 1,
  },

  homeSplitRow: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeSplitLeft: {
    flexGrow: 65,
    flexBasis: 540,
    minWidth: 480,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 4,
  },
  homeSplitRight: {
    flexGrow: 35,
    flexBasis: 320,
    minWidth: 300,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  homeCardHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  homeCardTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: 0.1,
  },

  homeRecentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  homeRecentThumb: {
    width: 60,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.cardElev,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  homeRecentThumbImg: { width: "100%", height: "100%" },
  homeRecentMain: { flex: 1.6, minWidth: 160 },
  homeRecentTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
  },
  homeRecentSub: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    marginTop: 1,
  },
  homeRecentSubmitter: {
    flex: 1,
    minWidth: 120,
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  homeStatusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  homeStatusPillText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  homeSkelLine: {
    height: 10,
    borderRadius: 4,
    backgroundColor: COCKPIT.cardElev,
  },
  homeEmptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.xl,
    gap: 6,
  },
  homeEmptyText: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
  },

  homeMtdKv: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 7,
  },
  homeMtdKvLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  homeMtdKvValue: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  homeMtdDivider: {
    height: 1,
    backgroundColor: COCKPIT.border,
    marginVertical: 8,
  },
  homeMtdCta: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.textPrimary,
  },
  homeMtdCtaText: {
    color: "#111111",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },

  homeFooterCard: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderStyle: "dashed",
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
    gap: spacing.sm,
    opacity: 0.9,
  },
  homeFooterHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  homeFooterTitle: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  homeStatsRow: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeStatCard: {
    flex: 1,
    minWidth: 180,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    padding: spacing.md,
    backgroundColor: COCKPIT.card,
  },
  homeStatLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    letterSpacing: 1,
    fontWeight: "800",
    marginBottom: 2,
  },
  homeStatValue: {
    color: COCKPIT.textPrimary,
    fontSize: 32,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.5,
  },
  // ----- MTD (Month-to-date) roll-up section -----
  mtdSection: {
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    backgroundColor: COCKPIT.card,
    gap: spacing.md,
  },
  mtdSectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  mtdSectionTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  mtdSectionSubtitle: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  mtdRefreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  mtdRefreshText: {
    color: COCKPIT.textPrimary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  mtdKpiRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
  },
  mtdKpiCard: {
    flexBasis: "23%",
    flexGrow: 1,
    minWidth: 200,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    padding: spacing.md,
    backgroundColor: COCKPIT.bg,
    gap: 6,
  },
  mtdKpiCardWide: {
    // "Amount Billed" is the headline card — always full width on its own
    // row so the R-value + billing breakdown gets breathing room.
    flexBasis: "100%",
    flexGrow: 1,
    minWidth: 280,
  },
  mtdKpiHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  mtdKpiLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    letterSpacing: 1,
    fontWeight: "800",
  },
  mtdKpiValue: {
    color: COCKPIT.textPrimary,
    fontSize: 28,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.4,
    marginTop: 2,
  },
  mtdKpiMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  mtdBreakdown: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: COCKPIT.border,
    gap: 6,
  },
  mtdBreakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.md,
  },
  mtdBreakdownLabel: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  mtdBreakdownMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    fontWeight: "500",
  },
  mtdBreakdownValue: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
  },
  mtdMiniList: {
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: COCKPIT.border,
    gap: 4,
  },
  mtdMiniListRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  mtdMiniListLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    flex: 1,
  },
  mtdMiniListValue: {
    color: COCKPIT.textPrimary,
    fontSize: 11,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  mtdCardCta: {
    marginTop: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
  },
  mtdCardCtaText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  // ---- Per-dealer deal outcomes list ----
  dealerListChevron: {
    marginLeft: 8,
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  dealerListLoading: {
    paddingVertical: spacing.lg,
    alignItems: "center",
  },
  dealerListWrap: {
    marginTop: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
    overflow: "hidden",
  },
  dealerListHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    backgroundColor: COCKPIT.cardElev,
  },
  dealerListHeaderCell: {
    flex: 1,
    color: COCKPIT.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    textAlign: "center",
  },
  dealerListRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  dealerListCell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  dealerListCellName: {
    flex: 2,
    alignItems: "flex-start",
    paddingRight: spacing.md,
  },
  dealerListCellTotal: {
    flex: 0.7,
  },
  dealerListName: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
  },
  dealerListPill: {
    minWidth: 44,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  dealerListPillMuted: {
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  dealerListPillText: {
    fontSize: 13,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
  },
  dealerListPillTextMuted: {
    color: COCKPIT.textMuted,
  },
  dealerListSubMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    marginTop: 2,
    fontWeight: "600",
  },
  dealerListPnl: {
    fontSize: 12,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.2,
  },
  dealerListTotalNum: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.3,
  },
  homeTilesRow: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeTile: {
    // Three-up on wide, wraps down on smaller widths. Flat charcoal
    // tile with no coloured tint — per Batch A design brief.
    flexBasis: "31%",
    flexGrow: 1,
    minWidth: 240,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    backgroundColor: COCKPIT.card,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 168,
  },
  homeTileIconChip: {
    width: 60, height: 60, borderRadius: 30,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: "transparent",
    alignItems: "center", justifyContent: "center",
    marginBottom: 4,
  },
  homeTileLabel: {
    color: COCKPIT.textPrimary,
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: -0.2,
    textAlign: "center",
  },
  homeTileHint: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: 4,
  },
  statPill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    alignItems: "center",
    minWidth: 90,
  },
  statPillLabel: { color: colors.textSecondary, fontSize: 10, letterSpacing: 1, fontWeight: "700" },
  statPillValue: { fontSize: 20, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"], letterSpacing: -0.2 },
  iconBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
  },
  iconBtnText: { color: colors.text, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  body: { flex: 1, flexDirection: "row", backgroundColor: COCKPIT.bg },
  leftPane: {
    borderRightWidth: 1,
    borderRightColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
  },
  filterRow: { padding: spacing.md, borderBottomWidth: 1, borderBottomColor: COCKPIT.border },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COCKPIT.bg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  searchInput: { flex: 1, color: COCKPIT.textPrimary, fontSize: 14, outlineStyle: "none" as any },
  chipsRow: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.bg,
  },
  chipActive: { backgroundColor: COCKPIT.textPrimary, borderColor: COCKPIT.textPrimary },
  chipText: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 1 },
  chipTextActive: { color: "#111111", fontWeight: "800" },
  chipBadge: {
    minWidth: 22,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: COCKPIT.border,
    alignItems: "center",
  },
  chipBadgeActive: { backgroundColor: "#111111" },
  chipBadgeText: { color: COCKPIT.textPrimary, fontSize: 10, fontWeight: "800" },
  chipBadgeTextActive: { color: COCKPIT.textPrimary },
  emptyList: { color: COCKPIT.textSecondary, textAlign: "center", marginTop: 40 },
  row: {
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
  },
  rowActive: { backgroundColor: COCKPIT.cardElev, borderLeftWidth: 3, borderLeftColor: COCKPIT.textPrimary },
  rowHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  rowRef: { color: COCKPIT.textPrimary, fontSize: 15, fontWeight: "800", fontFamily: fonts.mono, letterSpacing: 0.5 },
  rowBody: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  rowThumb: {
    width: 76,
    height: 58,
    borderRadius: radius.sm,
    overflow: "hidden",
    backgroundColor: COCKPIT.bg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: "center",
    justifyContent: "center",
  },
  rowThumbImg: { width: "100%", height: "100%" },
  rowBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm },
  rowBadgeText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
  rowTitle: { color: COCKPIT.textPrimary, fontSize: 15, fontWeight: "700", marginTop: 8, letterSpacing: 0.1 },
  rowSub: { color: COCKPIT.textSecondary, fontSize: 13, marginTop: 3, letterSpacing: 0.1 },
  rowDealer: { color: COCKPIT.textMuted, fontSize: 12, marginTop: 4, letterSpacing: 0.1 },
  rowPrice: {
    color: colors.success,
    fontSize: 16,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.1,
    marginTop: 6,
  },
  rowUnseenPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: "#FDECEA",
    borderWidth: 1,
    borderColor: "#B3261E",
  },
  rowUnseenPillText: {
    color: "#B3261E",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  detailUnseenBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: "#B3261E",
    backgroundColor: "#FDECEA",
  },
  detailUnseenTitle: {
    color: "#B3261E",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  detailUnseenHint: {
    color: "#6B2018",
    fontSize: 12,
    marginTop: 2,
    lineHeight: 16,
  },

  rightPane: { flex: 1, backgroundColor: COCKPIT.bg },
  detailEmpty: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm },
  detailEmptyText: { color: COCKPIT.textSecondary, fontSize: 15 },
  detailScroll: { padding: spacing.xl, maxWidth: 1200, gap: spacing.md, alignSelf: "center", width: "100%" },
  // -------- Admin dealer banner + hero title --------
  adminDealerBanner: {
    marginBottom: spacing.md,
    position: "relative",
  },
  adminDealerBannerCover: {
    width: "100%",
    // Match every other cover surface across the app — same 16:9
    // aspect so uploaded photos aren't cropped differently here.
    aspectRatio: 16 / 9,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    overflow: "hidden",
  },
  adminDealerBannerCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COCKPIT.bg,
  },
  adminDealerAvatarWrap: {
    position: "absolute",
    left: spacing.md,
    bottom: -22,
    padding: 3,
    backgroundColor: COCKPIT.bg,
    borderRadius: 40,
    zIndex: 2,
    boxShadow: "0 2px 6px rgba(0,0,0,0.15)" as any,
  },
  adminDealerAvatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  adminDealerAvatarFallback: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: COCKPIT.card,
    alignItems: "center",
    justifyContent: "center",
  },
  adminDealerBody: {
    paddingLeft: 88,
    paddingTop: 8,
    paddingBottom: 4,
    minHeight: 44,
    gap: 3,
  },
  adminDealerName: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  adminDealerJob: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    fontWeight: "500",
  },
  adminDealerCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  adminDealerCompany: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  adminHeroTitle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "stretch",
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    marginRight: spacing.md,
  },
  adminHeroAccent: {
    width: 6,
    borderRadius: 3,
    backgroundColor: COCKPIT.textPrimary,
  },
  adminHeroBrand: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 2.5,
    textTransform: "uppercase",
    marginTop: 6,
    marginBottom: 2,
  },
  adminHeroDerivative: {
    color: COCKPIT.textPrimary,
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.8,
    lineHeight: 34,
    fontFamily: fonts.heading,
  },
  adminHeroMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.4,
    marginTop: 6,
    fontVariant: ["tabular-nums"],
  },
  detailHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: spacing.md,
  },
  detailRef: { color: COCKPIT.textMuted, fontFamily: fonts.mono, fontSize: 13, fontWeight: "800", letterSpacing: 1.1 },
  detailTitle: { color: colors.text, fontSize: 28, fontWeight: "800", fontFamily: fonts.heading, marginTop: 6, letterSpacing: 0.3 },
  detailSub: { color: colors.textSecondary, fontSize: 15, marginTop: 4, letterSpacing: 0.1 },
  adminSubmittedBy: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    alignSelf: "flex-start",
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: radius.sm,
  },
  adminSubmittedByText: { color: colors.textSecondary, fontSize: 12 },
  adminSubmittedByBold: { color: colors.text, fontWeight: "700" },
  deleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.danger + "66",
    borderRadius: radius.sm,
    backgroundColor: colors.danger + "11",
  },
  deleteBtnText: { color: colors.danger, fontWeight: "700", fontSize: 12, letterSpacing: 0.5 },

  specsGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  specCell: {
    flex: 1,
    minWidth: 130,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.card,
  },
  specLabel: { color: COCKPIT.textSecondary, fontSize: 10, letterSpacing: 1, fontWeight: "700", marginBottom: 4 },
  specValue: { color: COCKPIT.textPrimary, fontSize: 15, fontWeight: "700" },

  photoRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm, flexWrap: "wrap" },
  photo: {
    width: 180,
    aspectRatio: 4 / 3,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    overflow: "hidden",
    position: "relative",
  },
  photoPlaceholder: { alignItems: "center", justifyContent: "center", gap: 4 },
  photoBadge: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    padding: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(0,0,0,0.72)",
  },
  photoBadgeText: { color: "#fff", fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  photoLabelDim: { color: colors.textDisabled, fontSize: 10, fontWeight: "700", letterSpacing: 1 },

  // Hero rating
  heroBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
    marginBottom: spacing.md,
  },
  heroLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  heroInfoBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  heroInfoText: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  heroRow: { flexDirection: "row", alignItems: "baseline" },
  heroValue: {
    color: COCKPIT.textPrimary,
    fontSize: 72,
    fontWeight: "900",
    fontFamily: fonts.mono,
    lineHeight: 78,
    letterSpacing: -2,
  },
  heroOutOf: { color: COCKPIT.textSecondary, fontSize: 22, fontWeight: "700", fontFamily: fonts.mono, marginLeft: 6 },
  heroBar: {
    height: 6,
    backgroundColor: COCKPIT.border,
    borderRadius: 3,
    marginTop: spacing.sm,
    overflow: "hidden",
  },
  heroBarFill: { height: "100%", backgroundColor: COCKPIT.textPrimary },
  heroBreakdown: { flexDirection: "column", gap: spacing.sm, minWidth: 130 },
  heroPill: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.bg,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  heroPillLabel: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  heroPillValue: { color: COCKPIT.textPrimary, fontSize: 13, fontWeight: "800", fontFamily: fonts.mono },

  groupTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.3,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  groupHint: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "500",
  },

  detailsList: {
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.md,
  },
  detailRowLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 14,
    fontWeight: "500",
    letterSpacing: 0.1,
  },
  detailRowValue: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.1,
    flex: 1,
    textAlign: "right",
  },

  infoCard: {
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
    gap: 4,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.md,
  },
  infoLabel: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 1, minWidth: 130 },
  infoValue: { color: COCKPIT.textPrimary, fontSize: 13, fontWeight: "700", flex: 1, textAlign: "right" },
  monoValue: { color: COCKPIT.textPrimary, fontSize: 12, fontFamily: fonts.mono, fontWeight: "700", flex: 1, textAlign: "right" },
  reconAmount: { color: COCKPIT.textPrimary, fontFamily: fonts.number, fontVariant: ["tabular-nums"], fontWeight: "700", fontSize: 15, letterSpacing: -0.1 },
  reconTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 10,
    paddingTop: 14,
  },
  reconTotal: { color: COCKPIT.textPrimary, fontFamily: fonts.number, fontVariant: ["tabular-nums"], fontWeight: "800", fontSize: 20, letterSpacing: -0.2 },
  reconThumbWrap: {
    width: 56,
    height: 56,
    borderRadius: radius.sm,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  adminReconCard: {
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.sm,
  },
  adminReconHeadRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  adminReconPhotoStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },

  dealerBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
  },
  boxTitle: { color: COCKPIT.textSecondary, fontSize: 12, fontWeight: "700", letterSpacing: 0.4 },
  // Pulsing "Previous submission found" banner rendered directly below
  // the hero Delete-button row. Deliberately bold red + high-contrast
  // white text with a live pulsing dot so admins spot it immediately.
  vinCompareBanner: {
    marginTop: spacing.md,
    borderRadius: radius.md,
    overflow: "hidden",
    // Subtle red glow (web-only; RN native ignores boxShadow gracefully).
    ...(Platform.OS === "web"
      ? { boxShadow: "0 0 0 3px rgba(220,38,38,0.15)" as any }
      : {}),
  },
  vinCompareBannerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
    backgroundColor: "#DC2626",
    borderRadius: radius.md,
  },
  vinCompareBannerDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#FEF3C7",
    borderWidth: 2,
    borderColor: "#fff",
  },
  vinCompareBannerTitle: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.3,
  },
  vinCompareBannerSub: {
    color: "#FEE2E2",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 2,
  },
  dealerName: { color: COCKPIT.textPrimary, fontSize: 15, fontWeight: "700", marginTop: 6 },
  dealerMeta: { color: COCKPIT.textSecondary, fontSize: 13, marginTop: 2 },
  dealerRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  whatsappBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "#25D366",
    backgroundColor: "#25D36618",
  },
  whatsappBtnText: { color: "#25D366", fontWeight: "800", fontSize: 13, letterSpacing: 0.5 },

  priceBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
  },
  priceBoxHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.sm },
  priceBadge: { color: COCKPIT.textPrimary, fontFamily: fonts.number, fontVariant: ["tabular-nums"], fontSize: 18, fontWeight: "800", letterSpacing: -0.2 },
  priceInputRow: {
    // Batch B.5 FIX: stack vertically — in the 35% right rail there
    // isn't enough horizontal space to safely place `[R price] [SEND]`
    // side-by-side without the button overlapping the input. Stacking
    // avoids any flex-shrink race and makes the primary CTA full-width
    // and prominent.
    flexDirection: "column",
    gap: spacing.sm,
    alignItems: "stretch",
  },
  // -------- Update Price flow --------
  priceNotesReadout: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: spacing.sm,
    padding: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  priceUpdateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.textPrimary,
  },
  priceUpdateBtnText: {
    color: "#111111",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  priceUpdateHint: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    marginTop: 6,
    fontStyle: "italic",
    textAlign: "center",
  },
  priceModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.lg,
  },
  priceModalCard: {
    width: "100%",
    maxWidth: 520,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  priceModalHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: spacing.sm,
  },
  priceModalTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  priceModalCurrent: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  priceModalCurrentLbl: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.2,
  },
  priceModalCurrentVal: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
  },
  priceModalLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    marginTop: 4,
  },
  priceModalRequired: {
    color: "#B3261E",
    fontWeight: "800",
  },
  priceModalComment: {
    color: colors.text,
    fontSize: 14,
    padding: 12,
    minHeight: 80,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    textAlignVertical: "top",
  },
  priceModalNotes: {
    color: colors.text,
    fontSize: 13,
    padding: 12,
    minHeight: 56,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    textAlignVertical: "top",
  },
  priceModalActions: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  priceModalCancel: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  priceModalCancelText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  priceModalSave: {
    flex: 1.4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
  },
  priceModalSaveText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  priceInputWrap: {
    // Batch B.5 FIX: no `flex: 1` — row is now `flexDirection: "column"`
    // (see priceInputRow). The input wrap stretches naturally to the
    // row's cross-axis width.
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COCKPIT.bg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
  },
  currencyLabel: { color: COCKPIT.textSecondary, fontSize: 18, fontFamily: fonts.number, marginRight: 6 },
  priceInput: {
    flex: 1,
    color: COCKPIT.textPrimary,
    fontSize: 20,
    fontWeight: "700",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.2,
    paddingVertical: 12,
    outlineStyle: "none" as any,
  },
  sendBtn: {
    // Batch B.5 FIX: full-width stacked below the input. `flexShrink: 0`
    // guards against any accidental re-introduction of row layout.
    backgroundColor: COCKPIT.textPrimary,
    paddingHorizontal: spacing.lg,
    paddingVertical: 13,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: radius.sm,
    alignSelf: "stretch",
    flexShrink: 0,
  },
  sendBtnText: { color: "#111111", fontWeight: "800", fontSize: 14, letterSpacing: 0.3 },
  notesInput: {
    marginTop: spacing.sm,
    backgroundColor: COCKPIT.bg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    padding: spacing.md,
    color: COCKPIT.textPrimary,
    fontSize: 14,
    minHeight: 60,
    outlineStyle: "none" as any,
  },

  // Row holding a box title and its action (was referenced but never defined, so it rendered unstyled).
  analysisHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  analysisBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.card,
  },
  // Combined advisory shown below the AT + WBC deep-link cards in the
  // admin cockpit — subtle paper-toned strip so it doesn't compete
  // with the primary market-values panel above it.
  adminCompareAdvisory: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: spacing.sm,
    padding: spacing.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  adminCompareAdvisoryText: {
    flex: 1,
    color: COCKPIT.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  analyseBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: COCKPIT.textPrimary,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.textPrimary + "22",
    minWidth: 100,
    justifyContent: "center",
  },
  analyseBtnText: { color: COCKPIT.textPrimary, fontWeight: "800", fontSize: 11, letterSpacing: 1 },
  rangeBox: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    overflow: "hidden",
    marginTop: spacing.sm,
  },
  rangeCell: { flex: 1, padding: spacing.md, alignItems: "center", borderRightWidth: 1, borderRightColor: COCKPIT.border },
  rangeLabel: { color: COCKPIT.textSecondary, fontSize: 10, letterSpacing: 1, fontWeight: "700", marginBottom: 4 },
  rangeValue: { color: COCKPIT.textPrimary, fontSize: 16, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"], letterSpacing: -0.1 },
  tradeSplit: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  tradeCell: {
    flex: 1,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.bg,
    alignItems: "center",
  },
  summary: { color: COCKPIT.textPrimary, fontSize: 13, lineHeight: 20, marginTop: spacing.md },
  factorTitle: { color: COCKPIT.textSecondary, fontSize: 10, letterSpacing: 1, fontWeight: "700" },
  factorRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  factorText: { color: COCKPIT.textPrimary, fontSize: 12, flex: 1, lineHeight: 18 },
  disclaimer: { color: COCKPIT.textMuted, fontSize: 11, fontStyle: "italic", marginTop: spacing.sm },
  analysisEmpty: { color: COCKPIT.textSecondary, fontSize: 13, marginTop: spacing.sm, lineHeight: 19 },

  // === MARKET VALUES (Kredo snapshot) ===
  lockedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  lockedPillText: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  mvGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: spacing.sm,
    marginHorizontal: -spacing.xs,
  },
  mvBox: {
    width: "50%",
    padding: spacing.xs,
  },
  mvLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  mvValue: {
    color: COCKPIT.textPrimary,
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  mvMono: {
    fontFamily: fonts.mono,
    letterSpacing: 0.5,
  },

  // === Bimmervin (BMW factory spec) — web pills ===
  bimmerWebSubHeader: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: spacing.sm,
  },
  bimmerOptionsWebWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  bimmerOptionWebPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  bimmerOptionWebKind: {
    color: colors.textSecondary,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  bimmerOptionWebCode: {
    color: colors.text,
    fontSize: 11,
    fontFamily: fonts.mono,
    letterSpacing: 0.5,
    fontWeight: "700",
  },
  // Rich rows with descriptions — used when local dictionary knows the code.
  bimmerOptionsWebList: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 6,
  },
  bimmerOptionWebRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  bimmerOptionWebRowBare: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    backgroundColor: "transparent",
    opacity: 0.72,
  },
  bimmerOptionWebKindBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: colors.neon + "22",
    minWidth: 24,
    alignItems: "center",
  },
  bimmerOptionWebKindText: {
    color: colors.text,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  bimmerOptionWebCodeStrong: {
    color: colors.text,
    fontSize: 12,
    fontFamily: fonts.mono,
    fontWeight: "800",
    letterSpacing: 0.5,
    minWidth: 50,
  },
  bimmerOptionWebDesc: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 15,
    flex: 1,
  },
  bimmerOptionWebDescMuted: {
    color: colors.textSecondary,
    fontSize: 12,
    flex: 1,
    fontStyle: "italic",
  },

  // === VIN-LINKED REPORTS list ===
  reportRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.sm,
  },
  reportName: { color: COCKPIT.textPrimary, fontSize: 13, fontWeight: "700" },
  reportMeta: { color: COCKPIT.textSecondary, fontSize: 11, marginTop: 2 },
  reportStatusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  reportStatusText: {
    color: COCKPIT.textPrimary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },

  // === LICENSE DISK RAW DATA (fallback when we can't decode) ===
  diskData: {
    color: COCKPIT.textPrimary,
    fontSize: 12,
    fontFamily: fonts.mono,
    lineHeight: 17,
    marginTop: spacing.sm,
  },
  // Decoded license-disk rows — mirrors the mobile look.
  diskDecodedRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.md,
  },
  // Highlighted ownership badge at the top of the License Disk Data
  // section — matches the mobile styling.
  ownershipBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.md,
    marginBottom: 8,
    borderWidth: 1.5,
  },
  ownershipBadgeOne: { backgroundColor: "#1F7A3A22", borderColor: "#1F7A3A" },
  ownershipBadgeMulti: { backgroundColor: COCKPIT.bg, borderColor: COCKPIT.textPrimary },
  ownershipBadgeText: { fontSize: 15, fontWeight: "900", letterSpacing: 0.4 },
  ownershipBadgeTextOne: { color: "#4ADE80" },
  ownershipBadgeTextMulti: { color: COCKPIT.textPrimary },
  diskDecodedLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    width: 128,
  },
  diskDecodedValue: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontFamily: fonts.mono,
    letterSpacing: 0.3,
    flex: 1,
    textAlign: "right",
  },

  // === OFFER HISTORY entries ===
  offerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    gap: spacing.md,
  },
  offerPrice: { color: COCKPIT.textPrimary, fontSize: 15, fontWeight: "800" },
  offerNote: { color: COCKPIT.textSecondary, fontSize: 12, marginTop: 2, lineHeight: 17 },
  offerMeta: { color: COCKPIT.textSecondary, fontSize: 11, textAlign: "right" },
  // ---- Admin Deal Tracking (read-only) ----
  dealReadPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
  },
  dealReadPillText: {
    color: COCKPIT.textSecondary,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  dealAdminRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  dealAdminLbl: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  dealAdminOutcome: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    marginBottom: spacing.sm,
  },
  dealAdminOutcomeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  dealAdminVal: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  dealAdminMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    marginTop: 2,
    marginBottom: 4,
    textAlign: "right",
  },
  dealAdminPnl: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: "center",
  },
  dealAdminPnlLbl: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    marginBottom: 4,
  },
  dealAdminPnlVal: {
    fontSize: 26,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.4,
  },
  dealAdminPnlMargin: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  tyreHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  tyreSpecBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: "#000",
  },
  tyreSpecText: { color: "#fff", fontFamily: fonts.mono, fontSize: 13, fontWeight: "700", letterSpacing: 0.5 },
  tyreRimText: { color: COCKPIT.textSecondary, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  tyreTotalBox: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
    marginBottom: spacing.md,
    alignItems: "center",
  },
  tyreTotalLabel: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  tyreTotalValue: { color: COCKPIT.textPrimary, fontSize: 28, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"], letterSpacing: -0.3, marginTop: 4 },

  // ---- Batch B.5: 65/35 right-pane grid (web desktop ≥ 1024 only) ----
  // Pure structural wrappers; no palette or typography changes. Width
  // guard happens at the call site via `isWideGrid` so narrow web + any
  // sub-1024 preview path renders the inherited single-column flow.
  subDetailGrid: {
    flexDirection: "row",
    gap: 20,
    alignItems: "flex-start",
    width: "100%",
  },
  subDetailLeftCol: {
    flexBasis: "65%",
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    gap: spacing.md,
  },
  subDetailRightRail: {
    flexBasis: "35%",
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 300,
    gap: spacing.md,
    // position: "sticky" is a web-only CSS property; RN style passes
    // it through on the web platform via react-native-web. Harmless
    // on native (ignored). `top` is only meaningful under sticky.
    position: "sticky" as any,
    top: 20,
  },
  subDealerIdCompact: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  subDealerIdCompactAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  subDealerIdCompactName: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "800",
  },
  subDealerIdCompactMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
});
