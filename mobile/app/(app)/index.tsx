import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import * as React from "react";
import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, Image, Platform, useWindowDimensions, Alert, Linking } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSequence,
  runOnJS,
  Easing,
} from "react-native-reanimated";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEvent } from "expo";
import TradeAppWordmark from "@/src/components/TradeAppWordmark";
import { LinearGradient } from "expo-linear-gradient";
import AppIconTile from "@/src/components/home/AppIconTile";
import HeroAdRotator from "@/src/components/web/HeroAdRotator";
import IndustryNewsTicker from "@/src/components/web/IndustryNewsTicker";
import LiveSubmissionsTicker from "@/src/components/web/LiveSubmissionsTicker";
import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";
import { useFocusEffect, useRouter } from "expo-router";

import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import { HERO_VIDEO, type Tile, BASE_TILES, TILE_HEIGHT_MOBILE, TILE_HEIGHT_WIDE, PAGE_MAX_WIDTH } from "@/src/features/home/content";
import { makeStyles, webHomeStyles } from "@/src/features/home/styles";
import { type RewardsSummary } from "@/src/features/home/RewardsTile";
import { FlipTile } from "@/src/features/home/FlipTiles";

export default function HomeScreen() {
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  // Above this, we switch to a website-style layout: constrained max width,
  // three-column tile grid, quick-actions row across the top.
  const isWide = width >= 900;
  const styles = useMemo(() => makeStyles(colors, isWide, width), [colors, isWide, width]);
  const insets = useBottomTabBarHeight();
  const router = useRouter();
  const { user } = useAuth();
  const isSuspended = user?.active === false;

  // When a dealer's account is suspended (billing hold, admin action,
  // etc.) they must NOT be able to submit new valuations or place
  // covers. Tapping Get Cover / Give Cover pops a modal offering to
  // WhatsApp the admin directly with a pre-filled enquiry.
  const handleGuardedNavigate = React.useCallback(
    (target: string, tileLabel: string) => {
      if (!isSuspended) {
        router.push(target as never);
        return;
      }
      const dealership =
        user?.dealership?.name ||
        (user as any)?.company_info?.company_name ||
        "—";
      const userName =
        user?.name ||
        [user?.dealer_info?.first_name, user?.dealer_info?.last_name]
          .filter(Boolean)
          .join(" ") ||
        user?.email ||
        "—";
      const adminPhone = "27848819073";
      // Build the message in plain text first, then URL-encode the
      // whole thing exactly ONCE. Earlier version mixed hard-coded
      // `%0A` line breaks with `encodeURIComponent(dealership)` which
      // double-encoded any special characters (apostrophes, ampersands,
      // etc.) in dealership / user names — WhatsApp then displayed
      // literal "%20" and "%2F" tokens in the pre-filled body.
      const waMessage =
        "Hi TradeAPP Admin,\n\n" +
        "I'm enquiring about an account suspension.\n" +
        `Dealership: ${dealership}\n` +
        `User: ${userName}\n\n` +
        "Please assist us to reactivate the account.";
      const waUrl = `https://wa.me/${adminPhone}?text=${encodeURIComponent(waMessage)}`;
      const message =
        `Your account is currently suspended, so you can't ${tileLabel === "Get Cover" ? "submit new valuations" : "place covers"} right now.\n\n` +
        `Please contact the TradeAPP administrator to resolve this.`;
      if (Platform.OS === "web") {
        const ok = (globalThis as any).confirm?.(
          `${message}\n\nOpen WhatsApp to message admin now?`
        );
        if (ok) (globalThis as any).open?.(waUrl, "_blank");
        return;
      }
      Alert.alert(
        "Account suspended",
        message,
        [
          { text: "Ignore", style: "cancel" },
          {
            text: "WhatsApp Admin",
            style: "default",
            onPress: async () => {
              try {
                await Linking.openURL(waUrl);
              } catch {
                Alert.alert(
                  "Could not open WhatsApp",
                  "Please install WhatsApp or contact +27 84 881 9073 directly."
                );
              }
            },
          },
        ],
        { cancelable: true }
      );
    },
    [isSuspended, router, user]
  );

  const firstName =
    user?.dealer_info?.first_name?.trim() ||
    user?.name?.split(" ")[0] ||
    (user?.email ? user.email.split("@")[0] : "");

  // Dealership label for the welcome header ("Welcome David from
  // TradeAPP Fourways Gardens (PTY) Ltd"). Falls back to company_info's
  // company_name for dealers who registered before we linked them to
  // a `dealership` doc.
  const dealershipName =
    user?.dealership?.name ||
    user?.company_info?.company_name ||
    "";

  const heroPlayer = useVideoPlayer(HERO_VIDEO, (p) => {
    // Client-supplied cinematic intro. Plays on every platform —
    // iOS, Android and Web. Muted so browser autoplay policies
    // allow it without a user gesture.
    //
    // Feb 2027 — the video's last frames feature a particle-shatter
    // that dissolves the "TRADE APP" logo. Clients wants the freeze
    // to land on the fully-revealed logo, not on the empty aftermath.
    // We solve that in two coordinated ways:
    //   1. `loop = false` — playback stops naturally, no restart.
    //   2. The timeUpdate subscriber below pauses the player at the
    //      logo-reveal moment (~7.5s in), before the shatter starts,
    //      so the last visible frame is the clean logo.
    p.loop = false;
    p.muted = true;
    p.timeUpdateEventInterval = 0.25;
    p.play();
  });

  // Auto-pause at the logo-reveal moment. Uses `expo`'s `useEvent` hook
  // to subscribe to expo-video's `timeUpdate` event. Cheap subscription
  // — fires 4×/second (250 ms interval configured above) — and only
  // triggers the pause once per playback cycle (guarded by a ref so
  // subsequent time updates after the pause are no-ops).
  //
  // Feb 2027 (glare fix) — the video's freeze frame has a subtle
  // radial spotlight/glare baked into the composition. On the smaller
  // web panel that reads as a washed-out grey ring around the logo.
  // Once we pause, we ALSO flip `heroEnded` on so the render layer
  // fades the VideoView out and reveals the crisp `HERO_LOGO`
  // (logo-tradeapp.png) still image underneath — no glare, no
  // artefacts, just a clean wordmark.
  const heroPaused = useRef(false);
  const [heroEnded, setHeroEnded] = useState(false);
  const HERO_FREEZE_AT = 7.5; // seconds — matches the logo-reveal frame
  // TransUnion Values Guide modal — standalone VIN+plate → values
  // lookup launched from the dealer-home tile. Shared across web
  // desktop, narrow web and native. See TuValuesGuideModal.tsx for
  // the full UX + backend contract (direct form of /api/kredo/tu-values).
  const [tuGuideOpen, setTuGuideOpen] = useState(false);  const heroTime = useEvent(heroPlayer, "timeUpdate", { currentTime: 0 });
  useEffect(() => {
    if (heroPaused.current) return;
    if (heroTime?.currentTime && heroTime.currentTime >= HERO_FREEZE_AT) {
      heroPaused.current = true;
      try {
        heroPlayer.pause();
      } catch { /* no-op */ }
      // Small delay so the fade feels natural (video fades → static logo appears).
      setTimeout(() => setHeroEnded(true), 100);
    }
  }, [heroTime, heroPlayer]);

  // Fetch the running "Value of Cars Covered in the last 30 Days" figure
  // so it can be surfaced on the Earn Rewards flip banner. Refreshed on
  // every focus so the number stays live without needing a hard reload.
  const [coversTotal30d, setCoversTotal30d] = useState<number | null>(null);
  const loadCoversTotal = useCallback(async () => {
    try {
      const r = await apiFetch("/api/stats/covers-30d");
      const t = Number((r as any)?.total_zar);
      if (Number.isFinite(t)) setCoversTotal30d(t);
    } catch {
      // Non-fatal — the tile will simply hide the stat row on failure.
    }
  }, []);
  useEffect(() => { loadCoversTotal(); }, [loadCoversTotal]);
  useFocusEffect(useCallback(() => { loadCoversTotal(); }, [loadCoversTotal]));

  // Deal-outcomes reporting tile — counts of submissions grouped by
  // whether the dealer marked "did the deal", "no deal", or hasn't yet
  // answered ("pending outcome"). Scoped to the caller's dealership on
  // the backend; admins see every dealership rolled up. Refreshes on
  // every focus so leaving-and-returning updates the numbers.
  type DealOutcomes = {
    pending: number;
    deal_done: number;
    no_deal: number;
    sold: number;
    total: number;
    gross_profit_zar: number;
  };
  const [dealOutcomes, setDealOutcomes] = useState<DealOutcomes | null>(null);
  const loadDealOutcomes = useCallback(async () => {
    try {
      const r = await apiFetch("/api/stats/deal-outcomes");
      if (r && typeof r === "object") setDealOutcomes(r as DealOutcomes);
    } catch {
      // Non-fatal — the tile stays hidden if the endpoint fails.
    }
  }, []);
  useEffect(() => { loadDealOutcomes(); }, [loadDealOutcomes]);
  useFocusEffect(useCallback(() => { loadDealOutcomes(); }, [loadDealOutcomes]));

  // TradeAPP Rewards — running balance + how far to the next voucher.
  // Powers the redesigned TakealotRewardsTile so dealers can see their
  // points and how much more they need to earn a Takealot voucher, all
  // from the home dashboard. Refreshed on every focus so returning from
  // the Rewards screen (which may have redeemed) immediately reflects
  // the new balance. Admins don't have a rewards ledger so we skip the
  // fetch for them entirely.
  type RewardsSummary = {
    balance: number;
    points_to_next_voucher: number;
    points_per_voucher: number;
    voucher_value_zar: number;
    voucher_provider: string;
    can_redeem: boolean;
  };
  const [rewards, setRewards] = useState<RewardsSummary | null>(null);
  const loadRewards = useCallback(async () => {
    if (user?.role === "admin") {
      setRewards(null);
      return;
    }
    try {
      const r = await apiFetch("/api/rewards/me");
      if (r && typeof r === "object") {
        setRewards({
          balance: Number((r as any).balance) || 0,
          points_to_next_voucher: Number((r as any).points_to_next_voucher) || 0,
          points_per_voucher: Number((r as any).points_per_voucher) || 50,
          voucher_value_zar: Number((r as any).voucher_value_zar) || 500,
          voucher_provider: String((r as any).voucher_provider || "Takealot"),
          can_redeem: !!(r as any).can_redeem,
        });
      }
    } catch {
      // Non-fatal — the tile falls back to its base copy without stats.
    }
  }, [user?.role]);
  useEffect(() => { loadRewards(); }, [loadRewards]);
  useFocusEffect(useCallback(() => { loadRewards(); }, [loadRewards]));

  // How many submissions are currently AVAILABLE for the caller to
  // cover — powers the badge on the "Give Cover" home tile so pricing
  // agents can see at a glance how much fresh work is waiting. Only
  // fetched when the caller is toggled as a pricing agent, and
  // refreshes on every focus so leaving-and-returning to home updates
  // the count without a manual pull-to-refresh.
  const [coversAvailable, setCoversAvailable] = useState<number | null>(null);
  const loadCoversAvailable = useCallback(async () => {
    if (!(user?.is_cover_agent ?? user?.is_pricing_agent)) {
      setCoversAvailable(null);
      return;
    }
    try {
      const r = await apiFetch("/api/cover/submissions");
      const arr = (r as any)?.submissions;
      if (Array.isArray(arr)) {
        // "Available" == subs the agent has NOT covered yet. Cover-
        // given rows come back in the same payload but with a truthy
        // `my_cover` field.
        const n = arr.filter((s: any) => !s.my_cover).length;
        setCoversAvailable(n);
      }
    } catch {
      // Non-fatal — the tile just shows the base hint if the fetch fails.
    }
  }, [user?.is_cover_agent, user?.is_pricing_agent]);
  useEffect(() => { loadCoversAvailable(); }, [loadCoversAvailable]);
  useFocusEffect(useCallback(() => { loadCoversAvailable(); }, [loadCoversAvailable]));

  // Admin-only — count of incoming (still-to-be-priced) submissions.
  // Powers the badge on the "Submissions" home tile so admins see at
  // a glance whether there's fresh work in the queue. Uses the tiny
  // `/api/admin/submissions/counts` endpoint (no submission payload)
  // so it's safe to refresh on every focus.
  const [incomingCount, setIncomingCount] = useState<number | null>(null);
  const loadIncomingCount = useCallback(async () => {
    if (user?.role !== "admin") {
      setIncomingCount(null);
      return;
    }
    try {
      const r = await apiFetch("/api/admin/submissions/counts");
      const n = (r as any)?.counts?.incoming;
      if (typeof n === "number") setIncomingCount(n);
    } catch {
      // Non-fatal — the tile falls back to the base hint.
    }
  }, [user?.role]);
  useEffect(() => { loadIncomingCount(); }, [loadIncomingCount]);
  useFocusEffect(useCallback(() => { loadIncomingCount(); }, [loadIncomingCount]));

  // Live-loaded advertising slots — replace the hardcoded 3 ads on the
  // "Advertising" tile with whatever the admin has configured via the
  // Admin Cockpit → Advertising module. If none are configured yet we
  // fall back to the bundled sample ads so the tile is never empty.
  // NOTE: declared BEFORE `dynamicTiles` (below) so its useMemo dep array
  // can reference `activeAds` without hitting a Temporal-Dead-Zone error
  // ("Cannot access 'activeAds' before initialization").
  type ActiveAd = { slot_number: number; image_base64: string; dealership_name?: string | null };
  const [activeAds, setActiveAds] = useState<ActiveAd[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch("/api/ads/active");
        if (!cancelled && Array.isArray(r?.ads)) setActiveAds(r.ads);
      } catch { /* ignore — falls back to bundled sample ads */ }
    })();
    return () => { cancelled = true; };
  }, []);

  // Dynamic tile list — inject the admin-managed active ads onto the
  // Advertising tile. The "value of cars covered" figure is now rendered
  // as its own standalone banner above the tile row (see below).
  const dynamicTiles = useMemo<Tile[]>(() => {
    return BASE_TILES.map((t) => {
      if (t.key === "ads" && activeAds.length) {
        return {
          ...t,
          ads: activeAds.map((a) => ({
            image: { uri: a.image_base64 },
            label: a.dealership_name || undefined,
          })),
        };
      }
      return t;
    });
  }, [activeAds]);

  // Quick-action cards — the primary tasks a dealer/admin comes here to do.
  // These render as flip tiles between the hero video and the marketing
  // tiles below. Each tile has its own accent colour so the row reads
  // like a legible dashboard at a glance.
  type QuickAction = {
    key: string;
    label: string;
    hint: string;
    icon: keyof typeof Ionicons.glyphMap | string;
    iconLib?: "ion" | "mci";
    to: string;
    tint: string;
    // Optional short label (usually a count) that renders as a small
    // pill in the top-right corner of the tile. Used by "Give Cover"
    // to surface the live number of submissions still needing a cover.
    badge?: string;
  };
  // Monochrome tint applied to every dealer-Home tile so the squircle
  // grid reads as a cohesive charcoal palette matching the web dealer
  // Home redesign. Admin cockpit tiles keep their individual accent
  // colours (they live on a different surface, not Home).
  const TILE_TINT_MONO = "#1C1C1E";
  // Native-only visual refresh (Feb 2026): track whether we're running
  // on iOS/Android so the native dealer-home palette, 2×3 grid colour
  // overrides and tile-removal rules can be applied without touching
  // the shared narrow-web / web-desktop branches. Dave's spec is firm
  // that both web branches must remain byte-identical.
  const isNativeMobile = Platform.OS !== "web";
  // New native palette — applied inline on the native branch via
  // style arrays so the shared `styles` block (used by narrow web)
  // stays unchanged. Mirrors Dave's Feb 2026 spec exactly.
  const NATIVE_PALETTE = {
    bg: "#0D0F11",
    card: "#191C20",
    border: "#30343A",
    text: "#F5F5F5",
    textMuted: "#B5B8BE",
    silver: "#D9DDE1",
  };
  const isAdmin = user?.role === "admin";
  const isPricingAgent = !!(user?.is_cover_agent ?? user?.is_pricing_agent); // Give Cover permission
  const quickActions: QuickAction[] = isAdmin
    ? [
        { key: "dealers", label: "Dealers", hint: "Approve, edit & manage accounts", icon: "people", to: "/(app)/dealers", tint: "#5B8DEF" },
        { key: "billing", label: "Billing", hint: "Invoices, credits & receipts", icon: "cash", to: "/(app)/billing", tint: "#22C55E" },
        { key: "rewards", label: "Rewards", hint: "Points, referrals & vouchers", icon: "gift", to: "/(app)/rewards", tint: "#F97316" },
        // Submissions tile — replaces the old "History" tile on the
        // admin cockpit (History is already reachable from the bottom
        // tab bar). Badge surfaces the live count of "incoming"
        // submissions still waiting to be priced so admins see the
        // work queue at a glance.
        {
          key: "submissions",
          label: "Submissions",
          hint: incomingCount != null && incomingCount > 0
            ? `${incomingCount} incoming · tap to review`
            : incomingCount === 0
              ? "No incoming submissions"
              : "Incoming · priced · archived",
          icon: "car-sport",
          to: "/(app)/submissions",
          tint: "#A78BFA",
          badge: incomingCount && incomingCount > 0 ? String(incomingCount) : undefined,
        },
        { key: "vin-reports", label: "VIN Reports", hint: "Order OEM & history reports for any VIN", icon: "document-text", to: "/(app)/vin-reports", tint: "#22C55E" },
        // Partner API — Kredo & other resellers. Manage API keys,
        // IP allowlists and rate limits. Same screen as the desktop
        // cockpit's "Partner API" tile — just wrapped for mobile
        // chrome. Admin-only.
        { key: "partner-api", label: "Partner API", hint: "Kredo resellers · keys · IPs · usage", icon: "git-network", to: "/(app)/partner-api", tint: "#14B8A6" },
        // Data Governance — audit trail, system log and trash (restore deleted records). Admin-only.
        { key: "governance", label: "Data Governance", hint: "Audit log · system log · trash", icon: "shield-half-outline", to: "/(app)/governance", tint: "#F59E0B" },
      ]
    : [
        // ============ TOP ROW (dealer home) ============
        // Ordered exactly per Nov 2026 spec:
        //   1. My Evaluations — dealer's own priced vehicles (routes
        //      to /history, which lists their submissions).
        //   2. Get Cover      — submit a new vehicle for cover.
        //   3. Give Cover     — pricing agents queue (managerial only).
        // Billing has been demoted OUT of tiles and now sits in the
        // bottom-tab bar for a cleaner primary-action row. The Stock
        // module was retired in the Feb 2027 Vehicle Detail refresh —
        // deal outcomes now live inline on each vehicle.
        // -------------------------------------------------
        {
          key: "my-evaluations",
          label: "My Evaluations",
          hint: "Your priced & pending vehicles",
          iconLib: "mci",
          icon: "clipboard-text-outline",
          to: "/(app)/submissions",
          tint: TILE_TINT_MONO,
        },
        { key: "get-cover", label: "Get Cover", hint: "Submit a vehicle · confirmed cover in 90 s", icon: "shield-outline", to: "/(app)/submit?intent=cover", tint: TILE_TINT_MONO },
        ...(isPricingAgent
          ? [{
              key: "cover",
              label: "Give Cover",
              hint: coversAvailable != null && coversAvailable > 0
                ? `${coversAvailable} car${coversAvailable === 1 ? "" : "s"} waiting · R10 each`
                : coversAvailable === 0
                  ? "No new submissions waiting"
                  : "Price blind submissions · R10 each",
              icon: "shield-checkmark-outline",
              to: "/(app)/cover",
              tint: TILE_TINT_MONO,
              badge: coversAvailable && coversAvailable > 0 ? String(coversAvailable) : undefined,
            }]
          : []),
        // ============ SECONDARY ROW ============
        { key: "rewards", label: "Rewards", hint: "Earn points & vouchers", icon: "medal-outline", to: "/(app)/rewards", tint: TILE_TINT_MONO },
        { key: "suppliers", label: "Suppliers", hint: "Recon suppliers · dealership catalog", iconLib: "mci", icon: "handshake-outline", to: "/(app)/suppliers", tint: TILE_TINT_MONO },
        // "VIN Reports" — standalone (no-submission) vendor report
        // ordering. Every user can access it regardless of pricing-
        // agent status. Sits as the 6th tile per Nov 2026 spec.
        { key: "vin-reports", label: "VIN Reports", hint: "Order OEM & history reports for any VIN", icon: "document-text-outline", to: "/(app)/vin-reports", tint: TILE_TINT_MONO },
      ];

  const tiles: Tile[] = dynamicTiles;

  // Split out the Ads + hero (trade) tiles so we can render them
  // side-by-side in a dedicated 2-column row on wide screens. On phones
  // both tiles remain in the main tile grid (stacked full-width).
  const adsTile = tiles.find((t) => t.key === "ads") || null;
  const tradeTile = tiles.find((t) => t.key === "trade") || null;
  const otherTiles = tiles.filter((t) => t.key !== "ads" && t.key !== "trade");
  const tilesForGrid = isWide ? otherTiles : tiles;

  // =====================================================================
  // Web-only dealer Home redesign (Feb 2027)
  //
  // Rendered ONLY when Platform.OS === "web" AND viewport >= 1024px AND
  // the user is a non-admin dealer. Native (iOS / Android) short-circuits
  // via Platform.OS and falls through to the <SafeAreaView> tree below.
  //
  // Everything is inline in this file by design — no new primitives, no
  // new context providers, no new theme files. All data sources are
  // already-declared state above (coversTotal30d, dealOutcomes, rewards,
  // coversAvailable, activeAds, firstName, dealershipName); all nav
  // targets reuse the same router paths the native tree uses.
  //
  // Styles are defined in `webHomeStyles` at the bottom of this file
  // (StyleSheet.create) so the JSX stays readable here.
  // =====================================================================
  const isWebDealerWide =
    Platform.OS === "web" && width >= 1024 && !isAdmin;

  if (isWebDealerWide) {
    const giveCoverBadge =
      typeof coversAvailable === "number" && coversAvailable > 0
        ? coversAvailable
        : null;
    const rewardsBadge = rewards?.can_redeem ? 1 : null;
    const dealPending = dealOutcomes?.pending ?? 0;

    // Nav items + footer live in (app)/_layout.tsx now (lifted Feb 2027
    // so they wrap every dealer page on web+wide, not just Home).

    // ---- shortcut tile grid data -------------------------------------
    // `iconLib` picks between Ionicons and MaterialCommunityIcons so we
    // can use MCI's exact-match "clipboard-text-outline" and
    // "handshake-outline" glyphs for Evaluations and Suppliers, while
    // keeping Ionicons for the two tiles where its outline variants are
    // already a clean fit (Rewards, VIN Reports).
    const shortcutTiles: Array<{
      key: string;
      label: string;
      iconLib: "ion" | "mci";
      icon: string;
      to: string;
      badge?: number | null;
      testID: string;
    }> = [
      { key: "evaluations", label: "My Evaluations", iconLib: "mci", icon: "clipboard-text-outline", to: "/(app)/submissions", badge: dealPending || null, testID: "web-tile-evaluations" },
      { key: "rewards",     label: "Rewards",        iconLib: "ion", icon: "medal-outline",          to: "/(app)/rewards",     badge: rewardsBadge,         testID: "web-tile-rewards" },
      { key: "suppliers",   label: "Suppliers",      iconLib: "mci", icon: "handshake-outline",      to: "/(app)/suppliers",   testID: "web-tile-suppliers" },
      { key: "vin-reports", label: "VIN Reports",    iconLib: "ion", icon: "document-text-outline",  to: "/(app)/vin-reports", testID: "web-tile-vin-reports" },
    ];

    return (
      <View style={webHomeStyles.safe} testID="web-dealer-home">
        <ScrollView
          contentContainerStyle={webHomeStyles.scroll}
          showsVerticalScrollIndicator={false}
        >
          {/* ---------- Welcome row ---------- */}
          {/* Home-only — the global top nav strip (TRADE[APP] + the 5
              native-styled icon tabs) lives in (app)/_layout.tsx now
              so every dealer page gets it. See the lift notes there. */}
          <View style={webHomeStyles.pageMax}>
            <View style={webHomeStyles.welcomeRow} testID="web-welcome-row">
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={webHomeStyles.welcomeTitle}>
                  Welcome back, {firstName || "Dealer"}.
                </Text>
                {dealershipName ? (
                  <Text style={webHomeStyles.welcomeSubtitle}>{dealershipName}</Text>
                ) : null}
              </View>
            </View>

            {/* ---------- Hero row: 2 cards ---------- */}
            <View style={webHomeStyles.heroRow}>
              {/* "Your next deal starts here" module (web-desktop only).
                  Redesigned 25 Oct 2026 — Dave handover:
                  - Heading and supporting line centred and visually
                    de-emphasised so the two buttons dominate the module.
                  - Buttons stack vertically, full-width within the card,
                    Get Cover (white) on top and Give Cover (silver) below.
                  - Leading shield icon and trailing arrow are
                    absolutely positioned at the button's edges so the
                    label stays centred regardless of label length.
                  - Live Give-Cover count is still sourced from
                    `coversAvailable`; the emerald badge sits inline
                    between the label and the trailing arrow via a
                    centred flex row so the label+badge group reads as
                    one centred unit and the badge disappears
                    entirely (no empty gap) when the count is 0.
                  Both onPress handlers, destinations, and the
                  `handleGuardedNavigate` suspension guard are unchanged. */}
              <View
                style={[webHomeStyles.card, webHomeStyles.heroCard]}
                testID="web-hero-your-next-deal"
              >
                <Text style={webHomeStyles.heroHeading}>
                  Your next deal starts here.
                </Text>
                <Text style={webHomeStyles.heroBody}>
                  Get cover for a vehicle or give cover to another dealer.
                </Text>
                <View style={webHomeStyles.heroCtaStack}>
                  <Pressable
                    testID="web-hero-get-cover"
                    onPress={() =>
                      handleGuardedNavigate("/(app)/submit?intent=cover", "Get Cover")
                    }
                    style={({ hovered, pressed }: any) => [
                      webHomeStyles.ctaBtn,
                      webHomeStyles.ctaBtnPrimary,
                      hovered && webHomeStyles.ctaBtnHover,
                      pressed && webHomeStyles.ctaBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Get Cover"
                  >
                    <Ionicons
                      name="shield-outline"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnLeadIcon}
                    />
                    <Text style={webHomeStyles.ctaBtnLabelDark}>GET COVER</Text>
                    <Ionicons
                      name="arrow-forward"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnTrailIcon}
                    />
                  </Pressable>
                  <Pressable
                    testID="web-hero-give-cover"
                    onPress={() =>
                      handleGuardedNavigate("/(app)/cover", "Give Cover")
                    }
                    style={({ hovered, pressed }: any) => [
                      webHomeStyles.ctaBtn,
                      webHomeStyles.ctaBtnSecondary,
                      hovered && webHomeStyles.ctaBtnHover,
                      pressed && webHomeStyles.ctaBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Give Cover"
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnLeadIcon}
                    />
                    <Text style={webHomeStyles.ctaBtnLabelDark}>GIVE COVER</Text>
                    {giveCoverBadge ? (
                      <View
                        style={webHomeStyles.ctaBadge}
                        testID="web-hero-give-cover-badge"
                        pointerEvents="none"
                      >
                        <Text style={webHomeStyles.ctaBadgeText}>
                          {giveCoverBadge > 99 ? "99+" : giveCoverBadge}
                        </Text>
                      </View>
                    ) : null}
                    <Ionicons
                      name="arrow-forward"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnTrailIcon}
                    />
                  </Pressable>
                </View>
              </View>

              {/* Hero-slot ad rotator — replaces the old "Value of Cars
                  Covered" KPI card. Ads come from the admin cockpit
                  (`/api/ads/active`, 10 fixed slots) and crossfade
                  every 8s with pause-on-hover / reduced-motion
                  support. Empty state renders a "Your brand here"
                  placeholder matching the previous bottom-ad fallback.
                  The deal-outcomes KPI is still reachable via the
                  Evaluations shortcut tile → `/deal-outcomes`. */}
              <HeroAdRotator activeAds={activeAds} />
            </View>

            {/* ---------- Shortcut tile row ---------- */}
            <View style={webHomeStyles.tilesRow} testID="web-tiles-row">
              {shortcutTiles.map((t) => (
                <Pressable
                  key={t.key}
                  testID={t.testID}
                  onPress={() => router.push(t.to as never)}
                  style={({ hovered }: any) => [
                    webHomeStyles.card,
                    webHomeStyles.tileCard,
                    hovered && webHomeStyles.cardHover,
                  ]}
                >
                  <View style={webHomeStyles.tileIconBadge}>
                    {t.iconLib === "mci" ? (
                      <MaterialCommunityIcons name={t.icon as any} size={22} color="#F2F2F7" />
                    ) : (
                      <Ionicons name={t.icon as any} size={22} color="#F2F2F7" />
                    )}
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={webHomeStyles.tileLabel}>{t.label}</Text>
                  </View>
                  {t.badge ? (
                    <View style={webHomeStyles.tileBadge}>
                      <Text style={webHomeStyles.tileBadgeText}>
                        {t.badge > 99 ? "99+" : t.badge}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              ))}
            </View>

            {/* ---------- TransUnion Values Guide tile ----------
                Standalone VIN + plate → trade/retail lookup. No
                submission required; every lookup is audited server-
                side in `tu_lookup_log`. Full-width tile below the
                shortcut grid (Dave Feb 2026). Opens TuValuesGuideModal
                (centred overlay on web, fullscreen on native). */}
            <Pressable
              testID="web-tu-values-guide-tile"
              onPress={() => setTuGuideOpen(true)}
              style={({ hovered, pressed }: any) => [
                webHomeStyles.card,
                webHomeStyles.tuGuideTile,
                hovered && webHomeStyles.tuGuideTileHover,
                pressed && { opacity: 0.95 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open TransUnion Values Guide"
            >
              <Image
                source={require("../../assets/vendor-logos/transunion-wordmark.png")}
                style={webHomeStyles.tuGuideWordmark}
                resizeMode="contain"
                accessibilityLabel="TransUnion"
              />
              <Text style={webHomeStyles.tuGuideTitle}>
                TransUnion Values Guide
              </Text>
              <View style={{ flex: 1 }} />
              <Ionicons name="chevron-forward" size={24} color="#F5F5F5" />
            </Pressable>

            {/* ---------- Live Submissions ticker ---------- */}
            {/* Cross-dealer "just now" feed, polled every 60s via
                /api/dealer/recent-submissions-ticker. Collapses to
                nothing when the feed is empty or during the initial
                load, so the home screen reclaims the reserved space.
                See /app/mobile/src/components/web/LiveSubmissionsTicker.tsx. */}
            <LiveSubmissionsTicker />

            {/* ---------- Industry News ticker ---------- */}
            {/* Static report highlights (AutoTrader Jan–Jun 2026).
                Local JSON, no network calls. Component collapses to
                nothing if no items are enabled, so the home screen
                reclaims the reserved space cleanly. See
                /app/mobile/src/components/web/IndustryNewsTicker.tsx. */}
            <IndustryNewsTicker />

            {/* Footer lives in (app)/_layout.tsx now — see lift notes above. */}
          </View>
        </ScrollView>
        <TuValuesGuideModal
          visible={tuGuideOpen}
          onClose={() => setTuGuideOpen(false)}
        />
      </View>
    );
  }

  return (
    <SafeAreaView
      style={[
        styles.safe,
        isNativeMobile && { backgroundColor: NATIVE_PALETTE.bg },
      ]}
      edges={["top", "left", "right"]}
    >
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets + spacing.xl }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.pageMax}>
          {/* Welcome header — greets the user by first name + dealership
              (Aug 2026 client request). Sub-copy removed per same
              request; the dealership name below the greeting grounds
              the page contextually. */}
          <View style={styles.welcomeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.welcomeEyebrow}>
                {isAdmin ? "ADMIN COCKPIT" : "DEALER PORTAL"}
              </Text>
              <Text style={styles.welcomeTitle} numberOfLines={1}>
                {firstName ? `Welcome ${firstName}` : "Welcome"}
              </Text>
              {!isAdmin && dealershipName ? (
                <Text style={styles.welcomeSub} numberOfLines={2}>
                  from {dealershipName}
                </Text>
              ) : isAdmin ? (
                <Text style={styles.welcomeSub} numberOfLines={2}>
                  Manage submissions, dealers and rewards from one place.
                </Text>
              ) : null}
            </View>
          </View>

          {/* Hero panel — capped height on wide screens so it stops
              swallowing the whole viewport, and full-bleed 16:9 on
              phones.
              Feb 2027 — client asked for the video to play on web too
              (previously we rendered a static text lockup). The
              same expo-video pipeline now drives all platforms; the
              only web-specific override is a shorter max-height so
              the hero doesn't dominate the browser viewport, and a
              tighter maxWidth so the panel stays visually contained.
              */}
          <View>
            <View
              style={[
                styles.heroWrap,
                Platform.OS === "web" && styles.heroWrapWeb,
                // Native-only (Feb 2026): the stock 16:9 hero panel
                // on a 390 px phone is ~220 px tall — way too much
                // dead space above/below the 72 px wordmark. Pin to
                // a fixed 150 px height so the mark reads prominent
                // without the excessive letterbox gaps Dave called out.
                isNativeMobile && {
                  height: 150,
                  aspectRatio: undefined as any,
                  maxHeight: undefined,
                },
              ]}
            >
              {/* Layer order (back → front):
                    1. Pure-text wordmark — always visible, pixel-perfect
                       at every viewport size, no PNG artefacts.
                    2. Cinematic video — plays over the top; hidden once
                       playback hits the 7.5s freeze mark so the final
                       state is the crisp wordmark from layer 1. */}
              <View style={styles.heroLogoBase} pointerEvents="none">
                <TradeAppWordmark size={72} />
              </View>
              <VideoView
                player={heroPlayer}
                style={[styles.hero, heroEnded && styles.heroHidden]}
                contentFit="cover"
                nativeControls={false}
                allowsFullscreen={false}
                allowsPictureInPicture={false}
                accessibilityLabel="TradeAPP"
              />
            </View>
          </View>

          {/* Quick-nav tiles — the primary secondary-destinations
              (Billing, History, Rewards, Dealers, Kredo, Give Cover…).
              Redesigned 2026-08 as iOS-inspired app-icon "squircles" so
              the grid stays clean on both mobile and web and reads at
              a glance. Rewards uses the same app-icon look, with the
              live points balance surfaced as the icon badge. */}
          <View style={styles.appIconGrid}>
            {quickActions.map((qa) => (
              <View
                key={qa.key}
                style={isWide ? styles.appIconCellWide : styles.appIconCell}
              >
                <AppIconTile
                  label={qa.label}
                  hint={qa.hint}
                  icon={qa.icon}
                  iconLib={qa.iconLib}
                  tint={
                    // Native-only visual refresh (Dave Feb 2026):
                    //   • Get Cover  → pure white tile, charcoal glyph
                    //   • Give Cover → silver tile, charcoal glyph
                    //   • Every other dealer tile stays on the shared
                    //     monochrome charcoal tint (TILE_TINT_MONO).
                    // Narrow web + admin cockpit keep their original
                    // tint untouched because `isNativeMobile` is false
                    // on web.
                    isNativeMobile && qa.key === "get-cover"
                      ? "#FFFFFF"
                      : isNativeMobile && qa.key === "cover"
                        ? NATIVE_PALETTE.silver
                        : qa.tint
                  }
                  iconColor={
                    isNativeMobile &&
                    (qa.key === "get-cover" || qa.key === "cover")
                      ? NATIVE_PALETTE.card
                      : undefined
                  }
                  badge={
                    qa.key === "rewards" && rewards?.balance
                      ? String(rewards.balance)
                      : qa.badge
                  }
                  onPress={() => {
                    // Suspension guard: Get Cover (submit valuations)
                    // and Give Cover (place cover offers) both require
                    // an active account. Other tiles are informational
                    // (Billing, History, Rewards…) and remain open.
                    if (qa.key === "get-cover" || qa.key === "cover") {
                      handleGuardedNavigate(qa.to, qa.label);
                      return;
                    }
                    router.push(qa.to as never);
                  }}
                  colors={colors}
                  testID={`app-icon-tile-${qa.key}`}
                />
              </View>
            ))}
          </View>

          {/* ---------- TransUnion Values Guide tile (native + narrow web) ----------
              Standalone VIN + plate → trade/retail lookup. No submission
              required; every lookup is audited server-side in
              `tu_lookup_log`. Positioned below the quick-nav grid
              (Dave Feb 2026). Logo + title + chevron only — no subtitle.
              Native uses the new palette (#191C20 card / #30343A
              border) while narrow web keeps the shared tuGuideTile
              style untouched. */}
          <Pressable
            testID="native-tu-values-guide-tile"
            onPress={() => setTuGuideOpen(true)}
            style={({ pressed }) => [
              styles.tuGuideTile,
              isNativeMobile && {
                backgroundColor: NATIVE_PALETTE.card,
                borderColor: NATIVE_PALETTE.border,
              },
              pressed && { opacity: 0.92 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open TransUnion Values Guide"
          >
            <Image
              source={require("../../assets/vendor-logos/transunion-wordmark.png")}
              style={styles.tuGuideWordmark}
              resizeMode="contain"
              accessibilityLabel="TransUnion"
            />
            <Text
              style={[
                styles.tuGuideTitle,
                isNativeMobile && { color: NATIVE_PALETTE.text },
              ]}
              numberOfLines={1}
            >
              TransUnion Values Guide
            </Text>
            <View style={{ flex: 1 }} />
            <Ionicons
              name="chevron-forward"
              size={22}
              color={isNativeMobile ? NATIVE_PALETTE.textMuted : "#F5F5F5"}
            />
          </Pressable>

          {/* Live "Value of Cars Covered in the last 30 Days" banner —
              hidden on native (Feb 2026 refresh) but preserved on
              narrow web so the shared code path remains byte-identical.
              Deliberately NOT a flip tile / not tied to rewards — it's a
              running figure of TradeAPP's real cover activity, formatted
              with comma thousand-separators (en-US). */}
          {!isNativeMobile && coversTotal30d != null ? (
            <View style={styles.coversBannerWrap}>
              <LinearGradient
                colors={[colors.primary + "55", colors.primary + "22", "transparent"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
              <View style={styles.coversBannerRow}>
                <View style={styles.coversBannerIconChip}>
                  <Ionicons name="trending-up" size={26} color={colors.primary} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.coversBannerEyebrow}>LIVE — LAST 30 DAYS</Text>
                  <Text style={styles.coversBannerLabel}>
                    Value of Cars Covered
                  </Text>
                  <Text style={styles.coversBannerValue} testID="covers-banner-value">
                    R{coversTotal30d.toLocaleString("en-US")}
                  </Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* -------- Deal Outcomes reporting tile --------
              Shows PENDING / DEAL DONE / NO DEAL DONE counts for the
              caller's dealership (admins see the global roll-up).
              Renders as three coloured pills + a "sold" callout so the
              dealer can spot pending outcomes at a glance. */}
          {dealOutcomes && dealOutcomes.total > 0 ? (
            <View style={styles.dealStatWrap} testID="deal-outcomes-tile">
              <Pressable
                style={styles.dealStatHead}
                onPress={() => router.push("/(app)/deal-outcomes?bucket=pending" as never)}
                testID="deal-outcomes-header"
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.dealStatEyebrow}>
                    {isAdmin ? "ALL DEALERSHIPS" : "YOUR DEALERSHIP"}
                  </Text>
                  <Text style={styles.dealStatTitle}>Deal Outcomes</Text>
                  <Text style={styles.dealStatSub}>
                    Tap for the 90-day report · outcome & win-rate.
                  </Text>
                </View>
                <View style={styles.dealStatTotalChip}>
                  <Text style={styles.dealStatTotalNum}>{dealOutcomes.total}</Text>
                  <Text style={styles.dealStatTotalLbl}>TOTAL</Text>
                </View>
              </Pressable>
              <View style={styles.dealStatRow}>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardPending]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=pending" as never)}
                  testID="deal-outcome-pending"
                >
                  <Ionicons name="hourglass-outline" size={16} color="#E5E7EB" />
                  <Text style={[styles.dealStatValue, { color: "#E5E7EB" }]}>
                    {dealOutcomes.pending}
                  </Text>
                  <Text style={styles.dealStatLabel}>PENDING</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    Awaiting outcome
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardDone]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=deal_done" as never)}
                  testID="deal-outcome-done"
                >
                  <Ionicons name="checkmark-circle" size={16} color="#1F7A3A" />
                  <Text style={[styles.dealStatValue, { color: "#1F7A3A" }]}>
                    {dealOutcomes.deal_done}
                  </Text>
                  <Text style={styles.dealStatLabel}>DEAL DONE</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    {dealOutcomes.sold} sold
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardNo]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=no_deal" as never)}
                  testID="deal-outcome-no"
                >
                  <Ionicons name="close-circle" size={16} color="#DC2626" />
                  <Text style={[styles.dealStatValue, { color: "#DC2626" }]}>
                    {dealOutcomes.no_deal}
                  </Text>
                  <Text style={styles.dealStatLabel}>NO DEAL</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    Not proceeded
                  </Text>
                </Pressable>
              </View>
              {/* Gross-profit strip removed Nov 2026 — the number was
                  informational rather than actionable and dealers found
                  it distracting under the primary Deal Outcomes counts. */}
            </View>
          ) : null}

          {/* Section heading above the marketing tiles on wide — helps
              signpost that the below area is the pitch, not primary UI. */}
          {isWide ? (
            <View style={styles.sectionHead}>
              <Text style={styles.sectionEyebrow}>WHY TRADEAPP</Text>
              <Text style={styles.sectionTitle}>Everything you need to trade with confidence</Text>
            </View>
          ) : null}

          {/* Compact iOS-style app-icon grid for quick-nav tiles. Renders
              4-up on phones and 6-up on wide screens. Sits above the
              marketing/hero tiles so the primary destinations are the
              first thing the eye lands on. */}

          {/* Flip-tiles — HIDDEN on native (Feb 2026 refresh removes
              the "Verified Dealer Network" flip tile and the companion
              Advertising flip tile from the dealer home). Narrow web
              keeps the full stack so the shared code path remains
              byte-identical for Dave's web browsers. */}
          {!isNativeMobile ? (
            <View style={styles.cardsWrap}>
              {tilesForGrid.map((t) => (
                <View
                  key={t.key}
                  style={[
                    styles.tileCol,
                    // Hero tiles get their own full-width layout so the
                    // 2:1 cinematic images can breathe — a tile jammed
                    // into a 1/3 grid cell crops off the right-hand
                    // product-mock preview.
                    t.heroes ? styles.tileColHero : null,
                  ]}
                >
                  <FlipTile
                    tile={t}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={t.key === "ads" ? 5000 : 0}
                  />
                </View>
              ))}
            </View>
          ) : null}

          {/* Wide-screen only: Trade heroes tile + Advertising tile
              side-by-side in ONE row. Both share the same total width
              as every other section on the page (welcome header, hero
              logo panel, app-icon row, live cover-value banner) so the
              layout reads as a coherent centred column. On phones the
              two tiles fall through the flip-tile grid above (stacked
              full-width) so this row is wide-only.
              The heroes tile keeps a wider column (58%) than ads (42%)
              because the baked-in 2:1 cinematic images carry marketing
              copy on the left AND a UI preview mock on the right — a
              50/50 split cropped the mock. Both tiles are the SAME
              vertical height so the row reads as balanced. */}
          {isWide && (tradeTile || adsTile) ? (
            <View style={styles.heroAdRow}>
              {tradeTile ? (
                <View style={styles.heroAdLeftCol}>
                  <FlipTile
                    tile={tradeTile}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={0}
                    outerStyle={styles.heroAdTileOuter}
                  />
                </View>
              ) : null}
              {adsTile ? (
                <View style={styles.heroAdRightCol}>
                  <FlipTile
                    tile={adsTile}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={5000}
                    outerStyle={styles.heroAdTileOuter}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Flip-tile usage hint — references the "Tap any card to
              flip through" interaction, which is gone on native after
              the Feb 2026 refresh. Narrow web + wide web still render
              the flip tiles, so the hint stays visible there. */}
          {!isNativeMobile ? (
            <View style={styles.hintRow}>
              <Ionicons name="finger-print-outline" size={14} color={colors.textSecondary} />
              <Text style={styles.hintText}>Tap any card to flip through — one point at a time.</Text>
            </View>
          ) : null}
        </View>
      </ScrollView>
      <TuValuesGuideModal
        visible={tuGuideOpen}
        onClose={() => setTuGuideOpen(false)}
      />
    </SafeAreaView>
  );
}

