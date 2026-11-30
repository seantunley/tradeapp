import type { MtdStats, DealerOutcome } from "@/src/features/admin-dashboard/cockpitTypes";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Animated } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { formatZAR } from "@/src/utils/format";
import { type Submission } from "@/src/features/admin-dashboard/types";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import type { useAdminPricingActions } from "@/src/features/admin-dashboard/hooks/useAdminPricingActions";

/** Month-to-date figures and dealer deal outcomes. */
export function useAdminDashboardStats(prev: ReturnType<typeof useAdminDashboardData> & ReturnType<typeof useAdminPricingActions>) {
  const {
    view,
    subs,
    incomingPulse,
    incomingSweep,
    incomingWobble,
    incomingTotal,
  } = prev;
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
  const fmtZAR = formatZAR;
 // one shared formatter (APP-11)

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

  return {
    mtd,
    setMtd,
    mtdLoading,
    setMtdLoading,
    loadMtd,
    dealerOutcomes,
    setDealerOutcomes,
    dealerOutcomesOpen,
    setDealerOutcomesOpen,
    dealerOutcomesLoading,
    setDealerOutcomesLoading,
    loadDealerOutcomes,
    monthLabel,
    fmtZAR,
    _authedUser,
    avatarInitials,
    todayLabel,
    homeIncomingRows,
    homeStatusChip,
  };
}
