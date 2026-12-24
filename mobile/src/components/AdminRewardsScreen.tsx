/**
 * Admin voucher-redemption inbox. Rendered inside the WebAdminDashboard when
 * `view === "rewards"`. Lists every voucher request across all dealerships
 * with Fulfil / Reject actions.
 */
import { useCallback, useEffect, useState, useMemo } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, TextInput, Linking, Platform } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { toast } from "@/src/components/feedback/toast";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { useCockpitColors, type CockpitPalette } from "@/src/theme/cockpit";
import PlusCircle from "lucide-react-native/icons/plus-circle";
import { AdminPage, Button, Card, PageHeader, Tabs } from "@/src/features/admin-shell/ui";
import { sastLocaleString } from "@/src/utils/sast";

type Redemption = {
  id: string;
  user_id: string;
  user_name?: string | null;
  user_email?: string;
  user_job_title?: string | null;
  dealership_id?: string | null;
  requested_email: string;
  points_cost: number;
  voucher_value_zar: number;
  voucher_provider: string;
  status: "pending" | "fulfilled" | "rejected";
  voucher_code?: string | null;
  user_phone?: string | null;
  admin_note?: string | null;
  requested_at: string;
  actioned_at?: string | null;
};

type RewardUser = {
  id: string;
  email: string;
  name: string;
  job_title?: string | null;
  active: boolean;
  dealership_id?: string | null;
  dealership_name?: string | null;
  balance: number;
};

type LeaderRow = {
  id: string;
  name: string;
  email: string;
  dealership_name?: string | null;
  job_title?: string | null;
  balance: number;
  lifetime_earned: number;
  rank: number;
};

type Leaderboard = {
  current: LeaderRow[];
  all_time: LeaderRow[];
  points_per_voucher: number;
};

export default function AdminRewardsScreen() {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const statusStyles = buildStatusStyles(colors);
  const statusTextStyles = buildStatusTextStyles(colors);
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [refreshing, setLoading] = useState(false);
  const [filter, setFilter] = useState<"pending" | "fulfilled" | "rejected" | "all">("pending");
  // Track pending count independently so we can badge the PENDING tab
  // regardless of which filter the admin currently has selected.
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [actionModal, setActionModal] = useState<{ type: "fulfill" | "reject"; r: Redemption } | null>(null);
  const [voucherCode, setVoucherCode] = useState("");
  const [adminNote, setAdminNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Leaderboard collapsed by default so incoming redemption requests
  // are always visible above the fold. Admins can expand it if they
  // want to see who's earning points.
  const [leaderOpen, setLeaderOpen] = useState(false);

  // Bonus-points grant state
  const [grantOpen, setGrantOpen] = useState(false);
  const [grantUsers, setGrantUsers] = useState<RewardUser[]>([]);
  const [grantLoading, setGrantLoading] = useState(false);
  const [grantSearch, setGrantSearch] = useState("");
  const [grantSelected, setGrantSelected] = useState<RewardUser | null>(null);
  const [grantPoints, setGrantPoints] = useState("");
  const [grantReason, setGrantReason] = useState("");
  const [grantSubmitting, setGrantSubmitting] = useState(false);

  // Leaderboard
  const [leaderboard, setLeaderboard] = useState<Leaderboard | null>(null);
  const [leaderTab, setLeaderTab] = useState<"current" | "all_time">("current");
  const [leaderRefreshing, setLeaderLoading] = useState(false);

  const leaderRequest = useCallback(() => apiFetch("/api/admin/rewards/leaderboard?limit=10"), []);
  // Non-blocking: the leaderboard is secondary to the request inbox.
  const leaderFail = useCallback((e: any) => console.warn("Leaderboard load failed:", e?.message), []);
  const leaderOpening = useLoadOnOpen(leaderRequest, { apply: setLeaderboard, fail: leaderFail });
  const loadLeaderboard = useCallback(async () => {
    setLeaderLoading(true);
    try {
      setLeaderboard(await leaderRequest());
    } catch (e: any) {
      leaderFail(e);
    } finally {
      setLeaderLoading(false);
    }
  }, [leaderRequest, leaderFail]);
  const leaderLoading = leaderRefreshing || leaderOpening;

  const request = useCallback(async () => {
    const path = filter === "all" ? "/api/admin/reward-redemptions" : `/api/admin/reward-redemptions?status=${filter}`;
    const res = await apiFetch(path);
    // Backend returns pending_count scoped to the SAME query, so we only trust it when we're actually asking for
    // pending. For any other filter, an extra lightweight count-only fetch (a failure just hides the badge).
    let pending: number | null = null;
    if (filter === "pending") {
      pending = (res.redemptions || []).length;
    } else {
      try {
        const p = await apiFetch("/api/admin/reward-redemptions?status=pending");
        pending = (p.redemptions || []).length;
      } catch { /* silent-ok: apiFetch reports a failed request; the badge just doesn't show */ }
    }
    return { redemptions: res.redemptions || [], pending };
  }, [filter]);
  const [failed, setFailed] = useState(false); // the list isn't known: never shown as "all caught up" (#1499)
  const apply = useCallback((r: { redemptions: any[]; pending: number | null }) => {
    setFailed(false);
    setRedemptions(r.redemptions);
    if (r.pending != null) setPendingCount(r.pending);
  }, []);
  const fail = useCallback((e: any) => {
    console.warn("voucher requests load:", e?.message);
    setFailed(true);
  }, []);
  const opening = useLoadOnOpen(request, { apply, fail });
  const load = useCallback(async () => {
    setLoading(true);
    const asked = authGeneration();
    try {
      const answer = await request();
      if (asked === authGeneration()) apply(answer);
    } catch (e: any) {
      if (asked === authGeneration()) fail(e);
    } finally {
      setLoading(false);
    }
  }, [request, apply, fail]);
  const loading = refreshing || opening;

  const openGrant = async () => {
    setGrantOpen(true);
    setGrantSelected(null);
    setGrantPoints("");
    setGrantReason("");
    setGrantSearch("");
    setGrantLoading(true);
    try {
      const res = await apiFetch("/api/admin/rewards/users");
      setGrantUsers(res.users || []);
    } catch (e: any) {
      toast.error("Couldn't load the dealer list", e);
    } finally {
      setGrantLoading(false);
    }
  };
  const submitGrant = async () => {
    if (!grantSelected) return;
    // Digits only: "1,000" or "1 000" would otherwise be read as 1.
    const pts = /^[+-]?\d+$/.test(grantPoints.trim()) ? Number(grantPoints.trim()) : 0;
    if (!pts) {
      toast.warning("Invalid points", "Enter a whole number that is not 0, with no spaces or commas, such as 1000. Start with - to take points off.");
      return;
    }
    if (!grantReason.trim()) {
      toast.warning("Reason required", "Please add a short reason for the adjustment — it's recorded in the audit log.");
      return;
    }
    setGrantSubmitting(true);
    const asked = authGeneration();
    try {
      const res = await apiFetch("/api/admin/rewards/grant", {
        method: "POST",
        body: JSON.stringify({
          user_id: grantSelected.id,
          points: pts,
          reason: grantReason.trim(),
        }),
      });
      if (asked !== authGeneration()) return;
      toast.success("Adjustment applied", `${grantSelected.name} · new balance ${res.balance} pt${res.balance === 1 ? "" : "s"}.`);
      setGrantOpen(false);
      loadLeaderboard();
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      toast.error("Couldn't apply the points adjustment", e);
    } finally {
      setGrantSubmitting(false);
    }
  };

  const openFulfill = (r: Redemption) => {
    setActionModal({ type: "fulfill", r });
    setVoucherCode("");
    setAdminNote("");
  };
  const openReject = (r: Redemption) => {
    setActionModal({ type: "reject", r });
    setVoucherCode("");
    setAdminNote("");
  };
  const submit = async () => {
    if (!actionModal) return;
    if (actionModal.type === "fulfill" && !voucherCode.trim()) {
      toast.warning("Voucher code required", "Paste the Takealot voucher code before sending.");
      return;
    }
    setSubmitting(true);
    const asked = authGeneration();
    try {
      const path = `/api/admin/reward-redemptions/${actionModal.r.id}/${actionModal.type}`;
      await apiFetch(path, {
        method: "POST",
        body: JSON.stringify({
          voucher_code: actionModal.type === "fulfill" ? voucherCode.trim() : undefined,
          admin_note: adminNote.trim() || undefined,
        }),
      });
      if (asked !== authGeneration()) return; // signed out meanwhile: the code and the message are not for whoever is here now
      // Saved: said at once, whatever happens to WhatsApp below.
      const fulfilled = actionModal.type === "fulfill";
      setActionModal(null);
      toast.success(fulfilled ? "Voucher marked as sent" : "Request rejected", fulfilled ? "The dealer's request is fulfilled." : "The points go back to the dealer.");
      // If this was a FULFILL action, pop open WhatsApp with a
      // pre-populated message containing the voucher code so the admin
      // just needs to tap send. `wa.me` accepts any URL-encoded text;
      // when no phone number is known we still open a compose window
      // and let the admin pick the contact.
      if (fulfilled) {
        const r = actionModal.r;
        const firstName = (r.user_name || "").trim().split(/\s+/)[0] || "";
        const amount = r.voucher_value_zar
          ? `R${r.voucher_value_zar.toLocaleString("en-ZA")}`
          : "";
        const provider = r.voucher_provider || "voucher";
        const code = voucherCode.trim();
        const note = adminNote.trim();
        const lines = [
          firstName ? `Hi ${firstName},` : "Hi there,",
          "",
          `Your ${amount} ${provider} voucher is ready 🎉`,
          "",
          `Voucher code: *${code}*`,
        ];
        if (r.requested_email) lines.push("", `Sent to: ${r.requested_email}`);
        if (note) lines.push("", note);
        lines.push("", "Thanks for being part of the TradeAPP Rewards Programme.", "— TradeAPP");
        const rawPhone = (r.user_phone || "").replace(/[^0-9+]/g, "");
        // Normalise SA numbers: strip a leading "0" and prepend "27"
        // so international WhatsApp always resolves. Leave already-
        // internationalised numbers (starting with "+" or "27") alone.
        let phone = rawPhone;
        if (phone.startsWith("+")) phone = phone.slice(1);
        else if (phone.startsWith("0") && phone.length === 10) phone = "27" + phone.slice(1);
        const text = encodeURIComponent(lines.join("\n"));
        const waUrl = phone
          ? `https://wa.me/${phone}?text=${text}`
          : `https://wa.me/?text=${text}`;
        try {
          if (Platform.OS === "web") {
            globalThis.open?.(waUrl, "_blank");
          } else {
            const supported = await Linking.canOpenURL(waUrl);
            if (asked !== authGeneration()) return; // the message holds the voucher code: never opened for the next person
            if (supported) await Linking.openURL(waUrl);
            else toast.warning("WhatsApp not installed", "Copy the code and message the dealer manually.");
          }
        } catch (waErr) {
          console.log("WhatsApp launch failed:", waErr);
        }
      }
      if (asked !== authGeneration()) return; // or while WhatsApp was opening: nothing to read again
      await load();
      if (asked === authGeneration()) loadLeaderboard();
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      toast.error("Couldn't update the redemption", e);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminPage testID="admin-rewards">
      <PageHeader
        title="Rewards"
        description="Dealers earn points and swap them for Takealot vouchers. Fulfil a request by pasting the voucher code; rejecting one returns the points."
        actions={<Button testID="grant-bonus-btn" icon={PlusCircle} label="Grant points" variant="primary" onPress={openGrant} />}
      />
      <Tabs
        label="Voucher requests"
        value={filter}
        onChange={setFilter}
        options={(["pending", "fulfilled", "rejected", "all"] as const).map((f) => ({
          value: f,
          label: f === "all" ? "All" : f[0].toUpperCase() + f.slice(1),
          count: f === "pending" && pendingCount > 0 ? pendingCount : undefined,
          testID: f === "pending" ? "pending-count-badge" : undefined,
        }))}
      />

      {/* Redemption inbox — rendered BEFORE the leaderboard so any
          incoming request is visible above the fold. */}
      {loading ? (
        <TradeAppLoading style={{ marginTop: spacing.xl }} color={colors.primary} />
      ) : failed ? (
        <Card>
          <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text style={{ flex: 1, color: colors.text }}>Couldn’t load the voucher requests.</Text>
            <Button label="Retry" onPress={() => { void load(); }} testID="rewards-retry" />
          </View>
        </Card>
      ) : redemptions.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="checkmark-done-outline" size={24} color={colors.textDisabled} />
          <Text style={styles.empty}>
            {filter === "pending"
              ? "No pending voucher requests. You're all caught up."
              : `No redemptions with status "${filter}".`}
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {redemptions.map((r) => (
            <View key={r.id} style={styles.card} testID={`redemption-${r.id}`}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.userName}>
                    {r.user_name || r.user_email}
                    {r.user_job_title ? <Text style={styles.jobTitle}> · {r.user_job_title}</Text> : null}
                  </Text>
                  <Text style={styles.userEmail}>Login: {r.user_email}</Text>
                  <Text style={styles.userEmail}>Send to: <Text style={styles.mono}>{r.requested_email}</Text></Text>
                  <Text style={styles.userEmail}>Requested: {r.requested_at ? sastLocaleString(r.requested_at, "en-ZA") : "date not recorded"}</Text>
                </View>
                <View style={styles.rightCol}>
                  <Text style={styles.amount}>R{r.voucher_value_zar}</Text>
                  <Text style={styles.provider}>{r.voucher_provider}</Text>
                  <View style={[styles.statusPill, statusStyles[r.status]]}>
                    <Text style={[styles.statusPillText, statusTextStyles[r.status]]}>{r.status[0].toUpperCase() + r.status.slice(1)}</Text>
                  </View>
                </View>
              </View>
              {r.status === "fulfilled" && r.voucher_code ? (
                <View style={styles.codeBox}>
                  <Text style={styles.codeLabel}>Sent code</Text>
                  <Text style={styles.code}>{r.voucher_code}</Text>
                  {r.admin_note ? <Text style={styles.noteTxt}>{r.admin_note}</Text> : null}
                </View>
              ) : null}
              {r.status === "rejected" && r.admin_note ? (
                <Text style={styles.rejectNote}>Rejected: {r.admin_note}</Text>
              ) : null}
              {r.status === "pending" ? (
                <View style={styles.actionsRow}>
                  <TouchableOpacity
                    testID={`reject-${r.id}`}
                    style={[styles.actionBtn, styles.rejectBtn]}
                    onPress={() => openReject(r)}
                  >
                    <Ionicons name="close-circle-outline" size={16} color={colors.danger} />
                    <Text style={styles.rejectBtnText}>Reject & refund</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    testID={`fulfill-${r.id}`}
                    style={[styles.actionBtn, styles.fulfillBtn]}
                    onPress={() => openFulfill(r)}
                  >
                    <Ionicons name="checkmark-circle" size={16} color={colors.onPrimary} />
                    <Text style={styles.fulfillBtnText}>Fulfil with code</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          ))}
        </ScrollView>
      )}

      {/* Leaderboard — collapsed by default; expand to see the top
          earners. Kept BELOW the request inbox so it never buries new
          requests again. */}
      <View style={styles.leaderCard} testID="rewards-leaderboard">
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => setLeaderOpen((v) => !v)}
          style={styles.leaderHead}
          testID="rewards-leaderboard-toggle"
        >
          <Ionicons name="trophy" size={16} color={colors.text} />
          <Text style={styles.leaderTitle}>Leaderboard</Text>
          {leaderOpen ? (
            <View style={styles.leaderTabs}>
              {(["current", "all_time"] as const).map((t) => (
                <TouchableOpacity
                  key={t}
                  onPress={(e) => {
                    // Prevent the outer toggle from collapsing when the
                    // inner segmented control is tapped.
                    e.stopPropagation();
                    setLeaderTab(t);
                  }}
                  style={[styles.leaderTab, leaderTab === t && styles.leaderTabActive]}
                  testID={`leader-tab-${t}`}
                >
                  <Text style={[styles.leaderTabText, leaderTab === t && styles.leaderTabTextActive]}>
                    {t === "current" ? "Current" : "All time"}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          <Ionicons
            name={leaderOpen ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.textSecondary}
            style={{ marginLeft: 6 }}
          />
        </TouchableOpacity>
        {leaderOpen ? (
          leaderLoading ? (
            <TradeAppLoading style={{ marginVertical: spacing.md }} color={colors.primary} />
          ) : (() => {
            const rows = (leaderboard?.[leaderTab] || []) as LeaderRow[];
            if (rows.length === 0) {
              return <Text style={styles.leaderEmpty}>No dealers have earned points yet.</Text>;
            }
            return (
              <View>
                {rows.map((r) => {
                  const value = leaderTab === "current" ? r.balance : r.lifetime_earned;
                  const medal =
                    r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : "";
                  return (
                    <View key={r.id} style={styles.leaderRow} testID={`leader-row-${r.id}`}>
                      <View style={styles.leaderRank}>
                        {medal ? (
                          <Text style={styles.leaderMedal}>{medal}</Text>
                        ) : (
                          <Text style={styles.leaderRankNum}>{r.rank}</Text>
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.leaderName} numberOfLines={1}>
                          {r.name}
                          {r.job_title ? (
                            <Text style={styles.leaderJob}> · {r.job_title}</Text>
                          ) : null}
                        </Text>
                        <Text style={styles.leaderMeta} numberOfLines={1}>
                          {r.dealership_name || r.email}
                        </Text>
                      </View>
                      <Text style={styles.leaderValue}>
                        {value}
                        <Text style={styles.leaderValueUnit}> pts</Text>
                      </Text>
                    </View>
                  );
                })}
              </View>
            );
          })()
        ) : null}
      </View>

      {actionModal ? (
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {actionModal.type === "fulfill" ? "Send voucher" : "Reject request"}
            </Text>
            <Text style={styles.modalSub}>
              {actionModal.r.user_name || actionModal.r.user_email} · R{actionModal.r.voucher_value_zar} {actionModal.r.voucher_provider}
            </Text>
            {actionModal.type === "fulfill" ? (
              <>
                <Text style={styles.modalLabel}>Voucher code</Text>
                <TextInput
                  testID="voucher-code-input"
                  style={styles.modalInput}
                  value={voucherCode}
                  onChangeText={setVoucherCode}
                  placeholder="TAKEALOT-XXXX-XXXX-XXXX"
                  placeholderTextColor={colors.textDisabled}
                  editable={!submitting}
                  autoCapitalize="characters"
                />
                <Text style={styles.modalHint}>
                  Paste the code you&apos;ll email to {actionModal.r.requested_email}. The dealer will see this code in-app once you send.
                </Text>
              </>
            ) : null}
            <Text style={styles.modalLabel}>NOTE {actionModal.type === "reject" ? "(shown to dealer)" : "(optional)"}</Text>
            <TextInput
              testID="admin-note-input"
              style={[styles.modalInput, { minHeight: 60 }]}
              value={adminNote}
              onChangeText={setAdminNote}
              multiline
              placeholder={actionModal.type === "reject" ? "Reason for rejection" : "Any note for the dealer"}
              placeholderTextColor={colors.textDisabled}
              editable={!submitting}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={[styles.modalBtn, styles.modalBtnGhost]} onPress={() => setActionModal(null)} disabled={submitting}>
                <Text style={styles.modalBtnGhostText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="modal-submit"
                style={[styles.modalBtn, actionModal.type === "fulfill" ? styles.modalBtnPrimary : styles.modalBtnDanger]}
                onPress={submit}
                disabled={submitting}
              >
                {submitting ? <TradeAppLoading color={actionModal.type === "fulfill" ? colors.onPrimary : "#FFFFFF"} /> : (
                  <Text style={actionModal.type === "fulfill" ? styles.modalBtnPrimaryText : styles.modalBtnDangerText}>
                    {actionModal.type === "fulfill" ? "Send" : "Reject"}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}

      {grantOpen ? (
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: "90%" }]}>
            <Text style={styles.modalTitle}>Grant bonus points</Text>
            <Text style={styles.modalSub}>
              Credit or debit a dealer&apos;s reward balance. Adjustments are recorded in the audit ledger under your admin account.
            </Text>

            {grantSelected ? (
              <View style={styles.selectedUserBox}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.userName}>{grantSelected.name}</Text>
                  <Text style={styles.userEmail}>{grantSelected.email}</Text>
                  {grantSelected.dealership_name ? (
                    <Text style={styles.userEmail}>{grantSelected.dealership_name}</Text>
                  ) : null}
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.balancePill}>{grantSelected.balance} pts</Text>
                  <TouchableOpacity onPress={() => setGrantSelected(null)}>
                    <Text style={styles.changeUserLink}>Change</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <>
                <Text style={styles.modalLabel}>Select dealer</Text>
                <TextInput
                  style={styles.modalInput}
                  value={grantSearch}
                  onChangeText={setGrantSearch}
                  placeholder="Search by name, email or dealership"
                  placeholderTextColor={colors.textDisabled}
                  autoCapitalize="none"
                />
                <ScrollView style={styles.userList} nestedScrollEnabled>
                  {grantLoading ? (
                    <TradeAppLoading style={{ marginVertical: spacing.md }} color={colors.primary} />
                  ) : (
                    grantUsers
                      .filter((u) => {
                        const q = grantSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          u.name.toLowerCase().includes(q) ||
                          (u.email || "").toLowerCase().includes(q) ||
                          (u.dealership_name || "").toLowerCase().includes(q)
                        );
                      })
                      .slice(0, 40)
                      .map((u) => (
                        <TouchableOpacity
                          key={u.id}
                          testID={`grant-pick-${u.id}`}
                          style={styles.userRow}
                          onPress={() => setGrantSelected(u)}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={styles.userName}>{u.name}</Text>
                            <Text style={styles.userEmail}>
                              {u.email}
                              {u.dealership_name ? ` · ${u.dealership_name}` : ""}
                            </Text>
                          </View>
                          <Text style={styles.balancePill}>{u.balance} pts</Text>
                        </TouchableOpacity>
                      ))
                  )}
                </ScrollView>
              </>
            )}

            {grantSelected ? (
              <>
                <Text style={styles.modalLabel}>Points (positive adds, negative removes)</Text>
                <TextInput
                  testID="grant-points-input"
                  style={styles.modalInput}
                  value={grantPoints}
                  onChangeText={setGrantPoints}
                  keyboardType="numbers-and-punctuation"
                  placeholder="50"
                  placeholderTextColor={colors.textDisabled}
                  editable={!grantSubmitting}
                />
                <View style={styles.quickRow}>
                  {[10, 25, 50, -10].map((v) => (
                    <TouchableOpacity
                      key={v}
                      style={styles.quickChip}
                      onPress={() => setGrantPoints(String(v))}
                    >
                      <Text style={styles.quickChipText}>{v > 0 ? `+${v}` : v}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.modalLabel}>Reason (kept in the audit log)</Text>
                <TextInput
                  testID="grant-reason-input"
                  style={[styles.modalInput, { minHeight: 60 }]}
                  value={grantReason}
                  onChangeText={setGrantReason}
                  multiline
                  placeholder="Bonus for onboarding / correction / verification test…"
                  placeholderTextColor={colors.textDisabled}
                  editable={!grantSubmitting}
                />
              </>
            ) : null}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnGhost]}
                onPress={() => setGrantOpen(false)}
                disabled={grantSubmitting}
              >
                <Text style={styles.modalBtnGhostText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="grant-submit"
                style={[
                  styles.modalBtn,
                  styles.modalBtnPrimary,
                  (!grantSelected || !grantPoints.trim() || !grantReason.trim()) && { opacity: 0.4 },
                ]}
                onPress={submitGrant}
                disabled={grantSubmitting || !grantSelected || !grantPoints.trim() || !grantReason.trim()}
              >
                {grantSubmitting ? (
                  <TradeAppLoading color={colors.onPrimary} />
                ) : (
                  <Text style={styles.modalBtnPrimaryText}>Apply</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
    </AdminPage>
  );
}

// ---------------------------------------------------------------------------
// Batch C1b — Web admin cockpit charcoal palette. Mirrors the pattern
// used in WebAdminDashboard
// (Batch A/B). This screen is only rendered inside WebAdminDashboard
// (Platform.OS === "web" && isAdmin), so native paths are unaffected.


const buildStatusStyles = (colors: CockpitPalette) => ({
  pending: { backgroundColor: colors.warnBg, borderColor: colors.warn },
  fulfilled: { backgroundColor: colors.okBg, borderColor: colors.ok },
  rejected: { backgroundColor: colors.dangerBg, borderColor: colors.danger },
} as Record<string, any>);
const buildStatusTextStyles = (colors: CockpitPalette) => ({
  pending: { color: colors.warn },
  fulfilled: { color: colors.ok },
  rejected: { color: colors.danger },
} as Record<string, any>);

const makeStyles = (colors: CockpitPalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, padding: spacing.md },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md, marginBottom: spacing.md },
  h1: { color: colors.text, fontSize: 22, fontWeight: "800", letterSpacing: 0.4 },
  sub: { color: colors.textSecondary, fontSize: 13, marginTop: 4 },
  grantBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.sm,
  },
  grantBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.4, fontSize: 12 },
  tabs: { flexDirection: "row", gap: 4, marginBottom: spacing.md },
  tab: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  tabActive: { backgroundColor: colors.text, borderColor: colors.text },
  tabBadge: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: colors.warn,
    alignItems: "center",
    justifyContent: "center",
  },
  tabBadgeText: {
    color: colors.onPrimary,
    fontSize: 10,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  tabText: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 1 },
  tabTextActive: { color: colors.onPrimary },
  empty: { color: colors.textSecondary, textAlign: "center", padding: spacing.xl },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.xl,
    gap: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    marginBottom: spacing.md,
  },
  list: { gap: 8 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  cardTop: { flexDirection: "row", gap: spacing.md },
  userName: { color: colors.text, fontSize: 14, fontWeight: "700" },
  jobTitle: { color: colors.textSecondary, fontStyle: "italic", fontWeight: "500" },
  userEmail: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
  mono: { fontFamily: fonts.mono, color: colors.text },
  rightCol: { alignItems: "flex-end", gap: 4 },
  amount: { color: colors.text, fontSize: 20, fontWeight: "800", fontFamily: fonts.number },
  provider: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: 1, marginTop: 4 },
  statusPillText: { fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  codeBox: { marginTop: spacing.sm, padding: spacing.sm, backgroundColor: colors.bg, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  codeLabel: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1.2 },
  code: { color: colors.text, fontFamily: fonts.mono, fontSize: 14, fontWeight: "800", marginTop: 4 },
  noteTxt: { color: colors.textSecondary, fontSize: 12, marginTop: 4, fontStyle: "italic" },
  rejectNote: { color: colors.danger, fontSize: 12, marginTop: 6, fontStyle: "italic" },
  actionsRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  actionBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 10, borderRadius: radius.sm, borderWidth: 1 },
  // Reject row button is low-emphasis: transparent background with
  // a danger-tinted border + text so it reads as a destructive
  // option without competing with the primary Fulfil CTA next to it.
  rejectBtn: { borderColor: colors.danger, backgroundColor: "transparent" },
  rejectBtnText: { color: colors.danger, fontWeight: "700" },
  // Fulfil row button is the primary action — inverted ivory
  // (matches the Batch A/B / C1a pattern).
  fulfillBtn: { backgroundColor: colors.text, borderColor: colors.text },
  fulfillBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.4 },

  // Modal (overlays)
  modalBackdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: spacing.md },
  // modalCard lifts to colors.card so it visibly rises above the
  // charcoal backdrop (previously was colors.bg, which blended into
  // the darkened scrim).
  modalCard: { width: "100%", maxWidth: 480, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: "800", letterSpacing: 0.4 },
  modalSub: { color: colors.textSecondary, fontSize: 13 },
  modalLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 1, marginTop: 4 },
  modalHint: { color: colors.textSecondary, fontSize: 12, fontStyle: "italic" },
  modalInput: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
  },
  modalActions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  modalBtn: { flex: 1, paddingVertical: 12, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  modalBtnGhost: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  modalBtnGhostText: { color: colors.textSecondary, fontWeight: "700" },
  modalBtnPrimary: { backgroundColor: colors.text },
  modalBtnPrimaryText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 1 },
  // Destructive confirm button uses a solid red ground (high
  // emphasis) — only reachable from the explicit "Reject request"
  // modal, so the saturated colour is intentional.
  modalBtnDanger: { backgroundColor: colors.danger },
  modalBtnDangerText: { color: "#FFFFFF", fontWeight: "800", letterSpacing: 1 },

  // Grant modal specifics
  userList: {
    maxHeight: 220,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    marginTop: 4,
  },
  userRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  balancePill: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 12,
    fontWeight: "800",
    backgroundColor: colors.cardElev,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  selectedUserBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.cardElev,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    marginTop: 4,
  },
  changeUserLink: { color: colors.textSecondary, fontSize: 11, marginTop: 4, textDecorationLine: "underline" },
  quickRow: { flexDirection: "row", gap: 6, marginTop: 6 },
  quickChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.cardElev,
  },
  quickChipText: { color: colors.text, fontSize: 12, fontWeight: "700", fontFamily: fonts.mono },

  // Leaderboard
  leaderCard: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  leaderHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: spacing.sm,
  },
  leaderTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.2,
    flex: 1,
  },
  leaderTabs: {
    flexDirection: "row",
    gap: 4,
    backgroundColor: colors.bg,
    borderRadius: 999,
    padding: 3,
    borderWidth: 1,
    borderColor: colors.border,
  },
  leaderTab: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  leaderTabActive: { backgroundColor: colors.text },
  leaderTabText: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  leaderTabTextActive: { color: colors.onPrimary },
  leaderEmpty: { color: colors.textSecondary, fontSize: 12, textAlign: "center", paddingVertical: spacing.md },
  leaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  leaderRank: { width: 28, alignItems: "center", justifyContent: "center" },
  leaderMedal: { fontSize: 18 },
  leaderRankNum: { color: colors.textSecondary, fontSize: 12, fontWeight: "800", fontFamily: fonts.mono },
  leaderName: { color: colors.text, fontSize: 13, fontWeight: "700" },
  leaderJob: { color: colors.textSecondary, fontWeight: "500", fontStyle: "italic" },
  leaderMeta: { color: colors.textSecondary, fontSize: 11, marginTop: 1 },
  leaderValue: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
    fontFamily: fonts.number,
  },
  leaderValueUnit: { color: colors.textSecondary, fontSize: 11, fontWeight: "700" },
});
