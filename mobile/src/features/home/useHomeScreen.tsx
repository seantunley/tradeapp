import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import * as React from "react";
import { Platform, useWindowDimensions, Alert, Linking } from "react-native";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer } from "expo-video";
import { useEvent } from "expo";
import { useFocusEffect, useRouter } from "expo-router";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch, listImageUri } from "@/src/api";
import { HERO_VIDEO, type Tile, BASE_TILES } from "@/src/features/home/content";
import { makeStyles } from "@/src/features/home/styles";
import { type RewardsSummary } from "@/src/features/home/RewardsTile";
import { useFeatures } from "@/src/utils/features";

export type DealOutcomes = {
    pending: number;
    deal_done: number;
    no_deal: number;
    sold: number;
    total: number;
    gross_profit_zar: number;
  };

export type ActiveAd = { slot_number: number; image_url?: string | null; image_base64?: string | null; dealership_name?: string | null };

export type QuickAction = {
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

/** State, data loading and handlers of the HomeScreen screen, returned as one view model. */
export function useHomeScreen() {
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
  // When a dealer's account is suspended (admin action,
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
        user?.company_info?.company_name ||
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
        void dialog.confirm({ title: "Account suspended", message: `${message}\n\nOpen WhatsApp to message admin now?`,
          confirmLabel: "WhatsApp Admin", cancelLabel: "Ignore" }).then((ok) => { if (ok) globalThis.open?.(waUrl, "_blank"); });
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
                toast.error(
                  "Couldn't open WhatsApp",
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
  const HERO_FREEZE_AT = 7.5;
 // seconds — matches the logo-reveal frame
  // TransUnion Values Guide modal — standalone VIN+plate → values
  // lookup launched from the dealer-home tile. Shared across web
  // desktop, narrow web and native. See TuValuesGuideModal.tsx for
  // the full UX + backend contract (direct form of /api/kredo/tu-values).
  const [tuGuideOpen, setTuGuideOpen] = useState(false);
  const heroTime = useEvent(heroPlayer, "timeUpdate", {
    currentTime: 0, currentLiveTimestamp: null, currentOffsetFromLive: null, bufferedPosition: 0,
  });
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
      // null until enough cars are in the total to keep individual dealers' prices private.
      const t = (r as any)?.total_zar;
      setCoversTotal30d(typeof t === "number" && Number.isFinite(t) ? t : null);
    } catch {
      // Non-fatal — the tile will simply hide the stat row on failure.
    }
  }, []);
  useFocusEffect(useCallback(() => { loadCoversTotal(); }, [loadCoversTotal]));
  const [dealOutcomes, setDealOutcomes] = useState<DealOutcomes | null>(null);
  const loadDealOutcomes = useCallback(async () => {
    try {
      const r = await apiFetch("/api/stats/deal-outcomes");
      if (r && typeof r === "object") setDealOutcomes(r as DealOutcomes);
    } catch {
      // Non-fatal — the tile stays hidden if the endpoint fails.
    }
  }, []);
  useFocusEffect(useCallback(() => { loadDealOutcomes(); }, [loadDealOutcomes]));
  const [rewards, setRewards] = useState<RewardsSummary | null>(null);
  const { rewards: rewardsOn } = useFeatures(); // the rewards module, off until the server switches it on (#440)
  const loadRewards = useCallback(async () => {
    if (user?.role === "admin" || !rewardsOn) {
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
  }, [user?.role, rewardsOn]);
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
  useFocusEffect(useCallback(() => { loadIncomingCount(); }, [loadIncomingCount]));
  const [activeAds, setActiveAds] = useState<ActiveAd[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch("/api/ads/active?light=1"); // images by link, not in the list (#592)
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
            image: { uri: listImageUri(a) ?? "" },
            label: a.dealership_name || undefined,
          })),
        };
      }
      return t;
    });
  }, [activeAds]);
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
  const isPricingAgent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
 // Give Cover permission
  const quickActions: QuickAction[] = ((isAdmin
    ? [
        { key: "dealers", label: "Dealers", hint: "Approve, edit & manage accounts", icon: "people", to: "/(app)/dealers", tint: "#5B8DEF" },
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
        { key: "partner-api", label: "Partner API", hint: "Resellers · keys · IPs · usage", icon: "git-network", to: "/(app)/partner-api", tint: "#14B8A6" },
        // Data Governance — audit trail, system log and trash (restore deleted records). Admin-only.
        { key: "governance", label: "Audit and logs", hint: "Findings · audit trail · system log · reports", icon: "shield-half-outline", to: "/(app)/governance", tint: "#F59E0B" },
      ]
    : [
        // ============ TOP ROW (dealer home) ============
        // Ordered exactly per Nov 2026 spec:
        //   1. My Evaluations — dealer's own priced vehicles (routes
        //      to /history, which lists their submissions).
        //   2. Get Cover      — submit a new vehicle for cover.
        //   3. Give Cover     — pricing agents queue (managerial only).
        // The Stock module was retired in the Feb 2027 Vehicle Detail refresh —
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
        { key: "get-cover", label: "Get Cover", hint: "Submit a vehicle for cover", icon: "shield-outline", to: "/(app)/submit?intent=cover", tint: TILE_TINT_MONO },
        ...(isPricingAgent
          ? [{
              key: "cover",
              label: "Give Cover",
              hint: coversAvailable != null && coversAvailable > 0
                ? `${coversAvailable} car${coversAvailable === 1 ? "" : "s"} waiting`
                : coversAvailable === 0
                  ? "No new submissions waiting"
                  : "Cover other dealers' cars",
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
      ]) as QuickAction[]).filter((a) => rewardsOn || a.key !== "rewards");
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
  // Used by the web layout.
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
  const allShortcutTiles: Array<{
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
  const shortcutTiles = allShortcutTiles.filter((t) => rewardsOn || t.key !== "rewards"); // no Rewards while off (#440)


  return {
    colors,
    width,
    isWide,
    styles,
    insets,
    router,
    user,
    isSuspended,
    handleGuardedNavigate,
    firstName,
    dealershipName,
    heroPlayer,
    heroPaused,
    heroEnded,
    setHeroEnded,
    HERO_FREEZE_AT,
    tuGuideOpen,
    setTuGuideOpen,
    heroTime,
    coversTotal30d,
    setCoversTotal30d,
    loadCoversTotal,
    dealOutcomes,
    setDealOutcomes,
    loadDealOutcomes,
    rewards,
    setRewards,
    loadRewards,
    coversAvailable,
    setCoversAvailable,
    loadCoversAvailable,
    incomingCount,
    setIncomingCount,
    loadIncomingCount,
    activeAds,
    setActiveAds,
    dynamicTiles,
    TILE_TINT_MONO,
    isNativeMobile,
    NATIVE_PALETTE,
    isAdmin,
    isPricingAgent,
    quickActions,
    tiles,
    adsTile,
    tradeTile,
    otherTiles,
    tilesForGrid,
    isWebDealerWide,
    giveCoverBadge,
    rewardsBadge,
    dealPending,
    shortcutTiles,
  };
}

export type HomeScreenVM = ReturnType<typeof useHomeScreen>;
