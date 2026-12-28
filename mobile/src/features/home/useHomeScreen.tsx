import { incomingTile } from "../submissions/queueCounts";
import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { Platform, useWindowDimensions } from "react-native";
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
import { useFeatures } from "@/src/utils/features";

export type DealOutcomes = {
    pending: number;
    deal_done: number;
    no_deal: number;
    sold: number;
    total: number;
  };

export type ActiveAd = { slot_number: number; image_url?: string | null; image_base64?: string | null; dealership_name?: string | null };

export type QuickAction = {
    key: string;
    label: string;
    hint: string;
    icon: keyof typeof Ionicons.glyphMap;
    to: string;
    tint: string;
    // Optional short label (a count) that renders as a small pill in the top-right corner of the tile: Submissions.
    badge?: string;
  };

/** State, data loading and handlers of the admin Home, returned as one view model. */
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
  const firstName =
    user?.dealer_info?.first_name?.trim() ||
    user?.name?.split(" ")[0] ||
    (user?.email ? user.email.split("@")[0] : "");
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
      } catch { /* silent-ok: the hero video may already be released; there is nothing to pause */ }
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
    } catch { /* silent-ok: apiFetch reports a failed request; the tile hides the stat row */ }
  }, []);
  useFocusEffect(useCallback(() => { loadCoversTotal(); }, [loadCoversTotal]));
  const [dealOutcomes, setDealOutcomes] = useState<DealOutcomes | null>(null);
  const loadDealOutcomes = useCallback(async () => {
    try {
      const r = await apiFetch("/api/stats/deal-outcomes");
      if (r && typeof r === "object") setDealOutcomes(r as DealOutcomes);
    } catch { /* silent-ok: apiFetch reports a failed request; the tile stays hidden */ }
  }, []);
  useFocusEffect(useCallback(() => { loadDealOutcomes(); }, [loadDealOutcomes]));
  const { rewards: rewardsOn } = useFeatures(); // the rewards module, off until the server switches it on (#440)
  // Admin-only — count of incoming (still-to-be-priced) submissions.
  // Powers the badge on the "Submissions" home tile so admins see at
  // a glance whether there's fresh work in the queue. Uses the tiny
  // `/api/admin/submissions/counts` endpoint (no submission payload)
  // so it's safe to refresh on every focus.
  const [incoming, setIncoming] = useState<{ count: number; partial: boolean } | null>(null);
  const [guideInUse, setGuideInUse] = useState<string | null>(null); // the TransUnion guide lookups use now, "2027-01" (#1593)
  const loadIncomingCount = useCallback(async () => {
    if (user?.role !== "admin") {
      setIncoming(null);
      return;
    }
    try {
      const r = await apiFetch("/api/admin/submissions/counts");
      setGuideInUse((r as any)?.tu_guide?.month ?? null);
      const n = (r as any)?.counts?.incoming;
      if (typeof n === "number") setIncoming({ count: n, partial: r.counts_truncated === true });
    } catch { /* silent-ok: apiFetch reports a failed request; the tile falls back to its base hint */ }
  }, [user?.role]);
  useFocusEffect(useCallback(() => { loadIncomingCount(); }, [loadIncomingCount]));
  const [activeAds, setActiveAds] = useState<ActiveAd[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch("/api/ads/active?light=1"); // images by link, not in the list (#592)
        if (!cancelled && Array.isArray(r?.ads)) setActiveAds(r.ads);
      } catch { /* silent-ok: apiFetch reports a failed request; the bundled sample ads show */ }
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
  // Native-only visual refresh (Feb 2026): track whether we're running
  // on iOS/Android so the native palette and tile-removal rules can be applied without touching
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
  };
  const quickActions = ([
    { key: "dealers", label: "Accounts", hint: "Dealerships, people and admins", icon: "people", to: "/(app)/dealers", tint: "#5B8DEF" },
    { key: "rewards", label: "Rewards", hint: "Points, referrals & vouchers", icon: "gift", to: "/(app)/rewards", tint: "#F97316" },
    // Submissions tile — replaces the old "History" tile on the
    // admin cockpit (History is already reachable from the bottom
    // tab bar). Badge surfaces the live count of "incoming"
    // submissions still waiting to be priced so admins see the
    // work queue at a glance.
    {
      key: "submissions",
      label: "Submissions",
      ...incomingTile(incoming?.count ?? null, incoming?.partial ?? false),
      icon: "car-sport",
      to: "/(app)/submissions",
      tint: "#A78BFA",
    },
    { key: "vin-reports", label: "Reports", hint: "Order OEM & history reports for any VIN", icon: "document-text", to: "/(app)/vin-reports", tint: "#22C55E" },
    // Partner API — Kredo & other resellers. Manage API keys,
    // IP allowlists and rate limits. Same screen as the desktop
    // cockpit's "Partner API" tile — just wrapped for mobile
    // chrome. Admin-only.
    { key: "partner-api", label: "Partner API", hint: "Resellers · keys · IPs · usage", icon: "git-network", to: "/(app)/partner-api", tint: "#14B8A6" },
    { key: "noc-status", label: "NOC status", hint: "Red, amber or green for each panel", icon: "pulse", to: "/status", tint: "#EC4899" },
    // Data Governance — audit trail, system log and trash (restore deleted records). Admin-only.
    { key: "governance", label: "Audit and logs", hint: "Findings · audit trail · system log · reports", icon: "shield-half-outline", to: "/(app)/governance", tint: "#F59E0B" },
  ] as QuickAction[]).filter((a) => rewardsOn || a.key !== "rewards");
  const tiles: Tile[] = dynamicTiles;
  // Split out the Ads + hero (trade) tiles so we can render them
  // side-by-side in a dedicated 2-column row on wide screens. On phones
  // both tiles remain in the main tile grid (stacked full-width).
  const adsTile = tiles.find((t) => t.key === "ads") || null;
  const tradeTile = tiles.find((t) => t.key === "trade") || null;
  const otherTiles = tiles.filter((t) => t.key !== "ads" && t.key !== "trade");
  const tilesForGrid = isWide ? otherTiles : tiles;

  return {
    colors,
    width,
    isWide,
    styles,
    insets,
    router,
    user,
    firstName,
    heroPlayer,
    heroPaused,
    heroEnded,
    setHeroEnded,
    HERO_FREEZE_AT,
    tuGuideOpen,
    guideInUse,
    setTuGuideOpen,
    heroTime,
    coversTotal30d,
    setCoversTotal30d,
    loadCoversTotal,
    dealOutcomes,
    setDealOutcomes,
    loadDealOutcomes,
    incomingPartial: incoming?.partial === true,
    loadIncomingCount,
    activeAds,
    setActiveAds,
    dynamicTiles,
    isNativeMobile,
    NATIVE_PALETTE,
    quickActions,
    tiles,
    adsTile,
    tradeTile,
    otherTiles,
    tilesForGrid,
  };
}

export type HomeScreenVM = ReturnType<typeof useHomeScreen>;
