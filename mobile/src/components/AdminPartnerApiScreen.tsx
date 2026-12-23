/**
 * AdminPartnerApiScreen — manage the TradeAPP VIN Data API (Kredo-style
 * reseller) partner clients and their billing.
 *
 * Renders inside the admin cockpit. Uses the same backend endpoints
 * documented in `/app/backend/routes/partner_api.py`:
 *   • GET  /api/admin/partner-clients
 *   • POST /api/admin/partner-clients
 *   • PATCH /api/admin/partner-clients/{id}
 *   • POST /api/admin/partner-clients/{id}/rotate-key
 *   • POST /api/admin/partner-clients/{id}/revoke
 *   • GET  /api/admin/partner-clients/{id}/usage?month=YYYY-MM
 *
 * Layout:
 *   1. Header with "Add new partner" CTA
 *   2. Grid of client cards — each shows name, key prefix, rate, active,
 *      current-month billing, and action buttons (view usage / rotate / revoke)
 *   3. Modal for creating a new client (returns the one-time raw key)
 *   4. Modal for viewing a client's monthly usage with a month picker
 */
import { parseTime, sastDate, sastDay, sastLocaleDateString, sastParts } from "@/src/utils/sast";
import * as Clipboard from "expo-clipboard";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { View, Text, StyleSheet, ScrollView, TextInput, Modal, Platform, Linking } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { useDialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { toast } from "@/src/components/feedback/toast";
import { router } from "expo-router";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { spacing, radius } from "@/src/theme";
import { useCockpitColors } from "@/src/theme/cockpit";
import Plus from "lucide-react-native/icons/plus";
import { AdminPage, Button, Card, PageHeader } from "@/src/features/admin-shell/ui";

// -----------------------------------------------------------------------------
// Batch C4a — Web admin cockpit charcoal palette.
//
// This file is reachable in two places:
//   • Native mobile route `/(app)/partner-api` (opened from the admin home
//     tile and wrapped by partner-api.tsx)
//   • Web admin cockpit (rendered inside WebAdminDashboard when
//     `view === "partner-api"`)
//
// Native path MUST stay byte-identical. We therefore use the C2a
// Platform.OS === "web" ternary idiom: on web the three component
// functions alias colors to COCKPIT_PALETTE (charcoal); on native, colors
// continues to point at the theme palette. Token values are identical to
// the C2a/C2b/C3a COCKPIT_PALETTE for cross-file consistency.


type PartnerClient = {
  id: string;
  name: string;
  api_key_prefix?: string;
  cost_zar_per_lookup: number;
  rate_limit_per_min?: number;
  contact_email?: string | null;
  ip_allowlist?: string[];
  active?: boolean;
  notes?: string | null;
  created_at?: string;
  key_rotated_at?: string;
  revoked_at?: string;
};

type UsageResp = {
  client: { id: string; name: string; cost_zar_per_lookup: number };
  month: string;
  stats: {
    successful_lookups: number;
    failed_lookups: number;
    served_from_cache: number;
    outvin_credits_burned: number;
    amount_zar: number;
  };
  recent_calls: Array<{
    vin: string;
    status_code: number;
    served_from_cache: boolean;
    cost_billed_zar: number;
    outvin_hit: boolean;
    started_at: string;
    error?: string | null;
  }>;
};

/** This month in South Africa, as the server counts it (YYYY-MM). */
function currentMonthKey() {
  return sastDate(new Date()).slice(0, 7);
}

/** The month an answer is for, as the server labels it: "2026-10" is "October 2026". */
const monthName = (key: string) => sastLocaleDateString(`${key}-01`, "en-ZA", { month: "long", year: "numeric" }) || key;

export default function AdminPartnerApiScreen() {
  const _themeColors = useCockpitColors();
  // Platform-gated palette (idiom identical to Batch C2a/C2b/C3a/C3b):
  // web admin cockpit renders on charcoal; native keeps the theme palette.
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const dlg = useDialog(); // closed with the screen and on a session change
  const { prompt: stepUpPrompt, send } = useStepUp();
  const [clients, setClients] = useState<PartnerClient[]>([]);
  const [refreshing, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<PartnerClient | null>(null);
  const [newKeyOverlay, setNewKeyOverlay] = useState<{ key: string; name: string } | null>(null);
  const [usageOpen, setUsageOpen] = useState<PartnerClient | null>(null);
  const [usage, setUsage] = useState<UsageResp | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [month, setMonth] = useState<string>(currentMonthKey());

  const request = useCallback(async () => {
    const r = await apiFetch("/api/admin/partner-clients");
    return Array.isArray(r?.clients) ? (r.clients as PartnerClient[]) : [];
  }, []);
  const [failed, setFailed] = useState(false);
  const apply = useCallback((rows: PartnerClient[]) => { setClients(rows); setFailed(false); }, []);
  const fail = useCallback((e: any) => { console.warn("partner clients load:", e); setFailed(true); }, []);
  const opening = useLoadOnOpen(request, { apply, fail });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      apply(await request());
    } catch (e) {
      fail(e);
    } finally {
      setLoading(false);
    }
  }, [request, apply, fail]);
  const loading = refreshing || opening;

  // The latest partner and month asked for: an answer for anything else, or after closing, is dropped (#1499).
  const asked = useRef(0);
  const openUsage = useCallback(async (client: PartnerClient, monthKey: string) => {
    const mine = ++asked.current;
    setUsageOpen(client);
    setMonth(monthKey);
    setUsageLoading(true);
    setUsage(null);
    try {
      const r = await apiFetch(`/api/admin/partner-clients/${client.id}/usage?month=${encodeURIComponent(monthKey.trim())}`);
      if (mine === asked.current) setUsage(r);
    } catch (e) {
      if (mine === asked.current) toast.error("Couldn't load API usage", e);
    } finally {
      if (mine === asked.current) setUsageLoading(false);
    }
  }, []);
  const closeUsage = () => { asked.current++; setUsageOpen(null); };

  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const copyKey = async (key: string) => {
    const ok = await Clipboard.setStringAsync(key).catch(() => false);  // silent-ok: shown: the button says the copy failed
    setCopied(ok ? "yes" : "failed");
  };
  const showKey = (key: string, name: string) => { setCopied(null); setNewKeyOverlay({ key, name }); };

  const rotate = useCallback(async (client: PartnerClient) => {
    const generation = authGeneration(); // the change goes out under this session or not at all
    const confirmed = await dlg.confirm({ title: "Rotate API key?",
      message: `${client.name}'s old key will stop working immediately. Continue?`, confirmLabel: "Rotate", destructive: true });
    if (!confirmed) return;
    try {
      const r = await send(generation, (session) =>
        apiFetch(`/api/admin/partner-clients/${client.id}/rotate-key`, { method: "POST", generation: session }));
      if (!r) return; // the sign-in check was cancelled: the old key still works
      if (r?.api_key) showKey(r.api_key, client.name);
      toast.success("API key rotated", `${client.name}'s old key stopped working. Give them the new one.`);
      await load();
    } catch (e) {
      toast.error("Couldn't rotate the API key", e);
    }
  }, [load, dlg, send]);

  const revoke = useCallback(async (client: PartnerClient) => {
    const generation = authGeneration();
    const confirmed = await dlg.confirm({ title: "Revoke access?",
      message: `${client.name} will lose API access: every call gets HTTP 401. Continue?`, confirmLabel: "Revoke", destructive: true });
    if (!confirmed) return;
    try {
      await apiFetch(`/api/admin/partner-clients/${client.id}/revoke`, { method: "POST", generation });
      toast.success("API access revoked", `${client.name} can no longer call the API.`);
      await load();
    } catch (e) {
      toast.error("Couldn't revoke the API key", e);
    }
  }, [load, dlg]);

  const switchOn = useCallback(async (client: PartnerClient) => {
    const generation = authGeneration();
    const confirmed = await dlg.confirm({ title: `Switch ${client.name} on again?`,
      message: "The key they had before works again. Rotate it afterwards if someone else may have it.", confirmLabel: "Switch on" });
    if (!confirmed) return;
    try {
      const r = await send(generation, (session) =>
        apiFetch(`/api/admin/partner-clients/${client.id}`, { method: "PATCH", body: JSON.stringify({ active: true }), generation: session }));
      if (!r) return; // the sign-in check was cancelled: still revoked
      toast.success("API access is back on", `${client.name} can call the API again.`);
      await load();
    } catch (e) {
      toast.error("Couldn't switch the partner on", e);
    }
  }, [load, dlg, send]);

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------
  return (
    <AdminPage scroll testID="admin-partner-api">
      <PageHeader
        title="Partner API"
        description="API keys, IP allowlists and monthly billing for partners who query the TradeAPP VIN data API."
        actions={<Button testID="partner-api-new" icon={Plus} label="Add partner" variant="primary" onPress={() => setCreateOpen(true)} />}
      />

      {/* Docs shortcut */}
      <View style={[styles.docsRow, { borderColor: colors.border, backgroundColor: colors.card }]}>
        <Ionicons name="document-text-outline" size={18} color={colors.primary} />
        <Text style={{ color: colors.text, fontSize: 13, flex: 1 }}>
          Partner integration guide, to send to any new partner
        </Text>
        <TouchableOpacity
          onPress={() => {
            // In-app route on both web (opens new tab) and native (opens
            // the docs screen inside the Expo Router stack).
            if (Platform.OS === "web") {
              window.open("/kredo-api/docs", "_blank");
            } else {
              router.push("/kredo-api/docs" as never);
            }
          }}
          style={styles.docsBtn}
          testID="partner-docs-view"
        >
          <Text style={{ color: colors.primary, fontSize: 12, fontWeight: "800" }}>View</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={async () => {
            // Backend PDF endpoint — public, no auth. On web we pop a
            // new tab (native download UI); on iOS/Android we use
            // Linking.openURL so the system opens the PDF in the
            // default viewer / browser.
            const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
            const url = `${base}/api/partner-api/docs.pdf`;
            try {
              if (Platform.OS === "web") {
                window.open(url, "_blank");
              } else {
                const ok = await Linking.canOpenURL(url);
                if (ok) await Linking.openURL(url);
                else toast.error("Couldn't open the usage PDF", "Try again in a moment.");
              }
            } catch (e: any) {
              toast.error("Couldn't open the usage PDF", e);
            }
          }}
          style={[styles.docsBtn, { backgroundColor: colors.primary + "18" }]}
          testID="partner-docs-download"
        >
          <Text style={{ color: colors.primary, fontSize: 12, fontWeight: "800" }}>Download PDF</Text>
        </TouchableOpacity>
      </View>

      {failed && !loading ? (
        <Card style={{ marginBottom: spacing.md }}>
          <View testID="partner-failed" accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text style={{ flex: 1, color: colors.text }}>
              {clients.length ? "Couldn't refresh the partners. This is what was loaded last." : "Couldn't load the partners."}
            </Text>
            <Button label="Retry" onPress={() => { void load(); }} testID="partner-retry" />
          </View>
        </Card>
      ) : null}
      {loading ? (
        <TradeAppLoading color={colors.primary} style={{ marginTop: spacing.xl }} />
      ) : failed && clients.length === 0 ? null : clients.length === 0 ? (
        <View style={[styles.emptyBox, { borderColor: colors.border }]}>
          <Ionicons name="cube-outline" size={30} color={colors.textDisabled} />
          <Text style={{ color: colors.text, fontSize: 15, fontWeight: "800", marginTop: 6 }}>
            No partner clients yet
          </Text>
          <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 4, textAlign: "center" }}>
            Add a partner to give them an API key, for example Kredo.
          </Text>
        </View>
      ) : (
        <View style={styles.grid}>
          {clients.map((c) => (
            <View key={c.id} style={[styles.clientCard, { borderColor: c.active === false ? colors.danger + "55" : colors.border }]}>
              <View style={styles.clientHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.clientName}>{c.name}</Text>
                  <Text style={styles.clientKey}>{c.api_key_prefix || "—"}</Text>
                </View>
                <View style={[styles.statusPill, {
                  backgroundColor: (c.active === false ? colors.danger : colors.success) + "22",
                  borderColor: (c.active === false ? colors.danger : colors.success) + "77",
                }]}>
                  <Text style={[styles.statusPillTxt, { color: c.active === false ? colors.danger : colors.success }]}>
                    {c.active === false ? "REVOKED" : "ACTIVE"}
                  </Text>
                </View>
              </View>
              <View style={styles.kv}>
                <Text style={styles.kvLabel}>Rate</Text>
                <Text style={styles.kvValue}>R{c.cost_zar_per_lookup} / lookup</Text>
              </View>
              <View style={styles.kv}>
                <Text style={styles.kvLabel}>Rate limit</Text>
                <Text style={styles.kvValue}>
                  {c.rate_limit_per_min === 0 ? "Unlimited" : `${c.rate_limit_per_min ?? 30} req/min`}
                </Text>
              </View>
              {c.contact_email ? (
                <View style={styles.kv}>
                  <Text style={styles.kvLabel}>Contact</Text>
                  <Text style={styles.kvValue}>{c.contact_email}</Text>
                </View>
              ) : null}
              {c.ip_allowlist && c.ip_allowlist.length > 0 ? (
                <View style={styles.kv}>
                  <Text style={styles.kvLabel}>IP allowlist</Text>
                  <Text style={styles.kvValue}>{c.ip_allowlist.join(", ")}</Text>
                </View>
              ) : null}
              <View style={styles.actionsRow}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: colors.primary }]}
                  onPress={() => openUsage(c, currentMonthKey())}
                  activeOpacity={0.85}
                >
                  <Ionicons name="cash-outline" size={14} color={colors.onPrimary} />
                  <Text style={[styles.actionBtnTxt, { color: colors.onPrimary }]}>Usage & Billing</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtnGhost, { borderColor: colors.primary }]}
                  onPress={() => setEditing(c)}
                  activeOpacity={0.85}
                  accessibilityLabel={`Edit ${c.name}`}
                >
                  <Ionicons name="create-outline" size={14} color={colors.primary} />
                  <Text style={[styles.actionBtnTxt, { color: colors.primary }]}>Edit</Text>
                </TouchableOpacity>
                {c.active !== false ? (<>
                  <TouchableOpacity
                    style={[styles.actionBtnGhost, { borderColor: colors.warning }]}
                    onPress={() => rotate(c)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="refresh" size={14} color={colors.warning} />
                    <Text style={[styles.actionBtnTxt, { color: colors.warning }]}>Rotate Key</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtnGhost, { borderColor: colors.danger }]}
                    onPress={() => revoke(c)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="close-circle" size={14} color={colors.danger} />
                    <Text style={[styles.actionBtnTxt, { color: colors.danger }]}>Revoke</Text>
                  </TouchableOpacity>
                </>) : (
                  <TouchableOpacity
                    style={[styles.actionBtnGhost, { borderColor: colors.primary }]}
                    onPress={() => switchOn(c)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="play" size={14} color={colors.primary} />
                    <Text style={[styles.actionBtnTxt, { color: colors.primary }]}>Switch on again</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          ))}
        </View>
      )}

      {/* ----- Create partner modal ----- */}
      {editing ? (
        <PartnerModal key={editing.id} client={editing} visible onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} />
      ) : null}
      <PartnerModal
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(key, name) => {
          showKey(key, name);
          setCreateOpen(false);
          load();
        }}
      />

      {/* ----- New-key overlay (one-time display) ----- */}
      {newKeyOverlay ? (
        <PopupModal transparent visible>
          <View style={styles.backdrop}>
            <View
              style={[
                styles.card,
                { backgroundColor: colors.paper },
                // C4a modal elevation (recon § 3): on web, promote to
                // colors.cardElev so the overlay lifts above the
                // same-tone cockpit backdrop. Native keeps paper.
                Platform.OS === "web" && { backgroundColor: colors.cardElev },
              ]}
            >
              <Text style={styles.cardTitle}>{newKeyOverlay.name} — new API key</Text>
              <Text style={{ color: colors.warning, fontSize: 12, marginBottom: 10 }}>
                ⚠ Save this key now. It will NOT be shown again.
              </Text>
              <View style={styles.keyBox}>
                <Text style={styles.keyText} selectable>{newKeyOverlay.key}</Text>
              </View>
              {copied === "failed" ? (
                <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 12, marginTop: 8 }}>
                  Couldn&apos;t copy the key. Select it above and copy it yourself before you press Done.
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
                <TouchableOpacity
                  style={[styles.actionBtnGhost, { borderColor: colors.primary, flex: 1 }]}
                  onPress={() => copyKey(newKeyOverlay.key)}
                >
                  <Ionicons name={copied === "yes" ? "checkmark" : "copy-outline"} size={14} color={colors.primary} />
                  <Text style={[styles.actionBtnTxt, { color: colors.primary }]}>{copied === "yes" ? "Copied" : "Copy"}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: colors.primary, flex: 1 }]}
                  onPress={() => setNewKeyOverlay(null)}
                >
                  <Text style={[styles.actionBtnTxt, { color: colors.onPrimary }]}>Done</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </PopupModal>
      ) : null}

      {/* ----- Usage modal ----- */}
      {usageOpen ? (
        <PopupModal transparent visible onRequestClose={closeUsage}>
          <View style={styles.backdrop}>
            <View
              style={[
                styles.usageSheet,
                { backgroundColor: colors.paper },
                Platform.OS === "web" && { backgroundColor: colors.cardElev },
              ]}
            >
              <View style={styles.usageHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{usageOpen.name} — Usage & Billing</Text>
                  <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                    Rate: R{usageOpen.cost_zar_per_lookup} per successful lookup
                  </Text>
                </View>
                <TouchableOpacity onPress={closeUsage} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={20} color={colors.text} />
                </TouchableOpacity>
              </View>

              {/* Month picker */}
              <View style={styles.monthRow}>
                <Text style={styles.kvLabel}>Month</Text>
                <TextInput
                  style={styles.monthInput}
                  value={month}
                  onChangeText={setMonth}
                  placeholder="YYYY-MM"
                  placeholderTextColor={colors.textDisabled}
                />
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: colors.primary }]}
                  onPress={() => openUsage(usageOpen, month)}
                >
                  <Text style={[styles.actionBtnTxt, { color: colors.onPrimary }]}>Reload</Text>
                </TouchableOpacity>
              </View>

              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: spacing.md }}>
                {usageLoading ? (
                  <TradeAppLoading color={colors.primary} style={{ marginTop: spacing.lg }} />
                ) : usage ? (
                  <>
                    <Text style={[styles.h3, { marginBottom: spacing.sm }]}>{monthName(usage.month)}</Text>
                    <View style={styles.statGrid}>
                      <StatTile label="Successful" value={String(usage.stats.successful_lookups)} tint={colors.success} />
                      <StatTile label="Failed" value={String(usage.stats.failed_lookups)} tint={colors.danger} />
                      <StatTile label="From cache" value={String(usage.stats.served_from_cache)} tint={colors.primary} />
                      <StatTile label="Outvin credits" value={String(usage.stats.outvin_credits_burned)} tint={colors.warning} />
                      <StatTile
                        label="Amount billable"
                        value={`R${usage.stats.amount_zar.toLocaleString()}`}
                        tint={colors.success}
                        big
                      />
                    </View>

                    <Text style={[styles.h3, { marginTop: spacing.md }]}>Recent calls</Text>
                    {usage.recent_calls.length === 0 ? (
                      <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 6 }}>No calls this period.</Text>
                    ) : (
                      <View style={styles.tbl}>
                        <View style={[styles.tblRow, styles.tblHead]}>
                          <Text style={[styles.tblCell, styles.tblCellHead, { flex: 1.8 }]}>VIN</Text>
                          <Text style={[styles.tblCell, styles.tblCellHead, { flex: 0.8 }]}>Status</Text>
                          <Text style={[styles.tblCell, styles.tblCellHead, { flex: 0.9 }]}>Cache</Text>
                          <Text style={[styles.tblCell, styles.tblCellHead, { flex: 0.9 }]}>Billed</Text>
                          <Text style={[styles.tblCell, styles.tblCellHead, { flex: 1.6 }]}>When</Text>
                        </View>
                        {usage.recent_calls.map((r, i) => (
                          <View key={i} style={styles.tblRow}>
                            <Text style={[styles.tblCell, { flex: 1.8 }]} numberOfLines={1}>{r.vin}</Text>
                            <Text style={[styles.tblCell, { flex: 0.8, color: r.status_code === 200 ? colors.success : colors.danger }]}>{r.status_code}</Text>
                            <Text style={[styles.tblCell, { flex: 0.9 }]}>{r.served_from_cache ? "cached" : (r.outvin_hit ? "Outvin" : "—")}</Text>
                            <Text style={[styles.tblCell, { flex: 0.9 }]}>R{r.cost_billed_zar}</Text>
                            <Text style={[styles.tblCell, { flex: 1.6 }]} numberOfLines={1}>{parseTime(r.started_at) ? `${sastDay(r.started_at)} ${String(sastParts(parseTime(r.started_at)!).hours).padStart(2, "0")}:${String(sastParts(parseTime(r.started_at)!).minutes).padStart(2, "0")}` : String(r.started_at ?? "")}</Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </>
                ) : (
                  <Text style={{ color: colors.textSecondary, textAlign: "center", marginTop: spacing.md }}>No data.</Text>
                )}
              </ScrollView>
            </View>
          </View>
        </PopupModal>
      ) : null}
      {stepUpPrompt}
    </AdminPage>
  );
}

/** "10" or "R10" as a whole number; null for anything else ("12.50", nothing), which is never saved as a guess (#1499). */
const whole = (text: string) => {
  const digits = /^r?\s*(\d{1,6})$/i.exec(text.trim());
  return digits ? Number(digits[1]) : null;
};

// ---------------------------------------------------------------------------
// Add partner, or edit the one given
// ---------------------------------------------------------------------------
function PartnerModal({
  client, visible, onClose, onCreated, onSaved,
}: {
  client?: PartnerClient;
  visible: boolean;
  onClose: () => void;
  onCreated?: (key: string, name: string) => void;
  onSaved?: () => void;
}) {
  const _themeColors = useCockpitColors();
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const saved = { rate: String(client?.cost_zar_per_lookup ?? 10), limit: String(client?.rate_limit_per_min ?? 30),
    contact: client?.contact_email ?? "", ips: (client?.ip_allowlist ?? []).join(", "), notes: client?.notes ?? "" };
  const [name, setName] = useState(client?.name ?? "");
  const [rate, setRate] = useState(saved.rate);
  const [rateLimit, setRateLimit] = useState(saved.limit);
  const [contact, setContact] = useState(saved.contact);
  const [ips, setIps] = useState(saved.ips);
  const [notes, setNotes] = useState(saved.notes);
  const [busy, setBusy] = useState(false);
  const stepUp = useStepUp();

  const reset = () => { setName(""); setRate("10"); setRateLimit("30"); setContact(""); setIps(""); setNotes(""); };

  const submit = async () => {
    if (!name.trim()) { toast.warning("Name required", "Give the API client a name."); return; }
    const cost_zar_per_lookup = whole(rate), rate_limit_per_min = whole(rateLimit);
    if ((!client || rate !== saved.rate) && !cost_zar_per_lookup) {
      toast.warning("Check the rate", "Enter whole rands above 0, for example 10.");
      return;
    }
    if (rate_limit_per_min === null) {
      toast.warning("Check the rate limit", "Enter a whole number of requests a minute, or 0 for no limit.");
      return;
    }
    const ip_allowlist = ips.split(",").map((s) => s.trim()).filter(Boolean);
    if (client) {
      const changes = {
        ...(rate !== saved.rate ? { cost_zar_per_lookup } : {}),
        ...(rateLimit !== saved.limit ? { rate_limit_per_min } : {}),
        ...(ips !== saved.ips ? { ip_allowlist } : {}),
        ...(contact !== saved.contact ? { contact_email: contact.trim() } : {}),
        ...(notes !== saved.notes ? { notes: notes.trim() } : {}),
      };
      if (!Object.keys(changes).length) { onClose(); return; }
      setBusy(true);
      try {
        await apiFetch(`/api/admin/partner-clients/${client.id}`, { method: "PATCH", body: JSON.stringify(changes) });
        toast.success("Partner saved", `${client.name}'s details are updated.`);
        onSaved?.();
      } catch (e) {
        toast.error("Couldn't save the partner", e);
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      const r = await stepUp.send(authGeneration(), (generation) => apiFetch("/api/admin/partner-clients", {
        method: "POST", generation,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          cost_zar_per_lookup,
          rate_limit_per_min,
          ip_allowlist,
          contact_email: contact.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
      }));
      if (r?.api_key) {
        onCreated?.(r.api_key, name.trim());
        reset();
      }
    } catch (e) {
      toast.error("Couldn't create the API client", e);
    } finally {
      setBusy(false);
    }
  };

  return (<>
    <PopupModal transparent visible={visible} onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.paper },
            Platform.OS === "web" && { backgroundColor: colors.cardElev },
          ]}
        >
          <Text style={styles.cardTitle}>{client ? `Edit ${client.name}` : "Add partner"}</Text>
          {client ? null : (<>
            <Text style={styles.formLbl}>Name *</Text>
            <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Kredo" placeholderTextColor={colors.textDisabled} />
          </>)}
          <Text style={styles.formLbl}>{client ? "Rate (R per lookup) *, for lookups from now on" : "Rate (R per lookup) *"}</Text>
          <TextInput testID="partner-rate" style={styles.input} value={rate} onChangeText={setRate} keyboardType="number-pad" />
          <Text style={styles.formLbl}>Rate limit (requests / minute — 0 = unlimited)</Text>
          <TextInput testID="partner-rate-limit" style={styles.input} value={rateLimit} onChangeText={setRateLimit} keyboardType="number-pad" placeholder="30" placeholderTextColor={colors.textDisabled} />
          <Text style={styles.formLbl}>Contact email</Text>
          <TextInput style={styles.input} value={contact} onChangeText={setContact} placeholder="integrations@partner.com" placeholderTextColor={colors.textDisabled} autoCapitalize="none" />
          <Text style={styles.formLbl}>IP allowlist (comma-separated, optional)</Text>
          <TextInput style={styles.input} value={ips} onChangeText={setIps} placeholder="203.0.113.10, 203.0.113.11" placeholderTextColor={colors.textDisabled} autoCapitalize="none" />
          <Text style={styles.formLbl}>Notes</Text>
          <TextInput style={[styles.input, { minHeight: 60 }]} value={notes} onChangeText={setNotes} multiline placeholder="Internal notes" placeholderTextColor={colors.textDisabled} />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
            <TouchableOpacity style={[styles.actionBtnGhost, { borderColor: colors.border, flex: 1 }]} onPress={() => { reset(); onClose(); }}>
              <Text style={[styles.actionBtnTxt, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionBtn, { backgroundColor: colors.primary, flex: 1 }]} onPress={submit} disabled={busy}>
              {busy ? <TradeAppLoading color={colors.onPrimary} /> : (
                <Text style={[styles.actionBtnTxt, { color: colors.onPrimary }]}>{client ? "Save" : "Create & Generate Key"}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </PopupModal>
    {stepUp.prompt}
  </>);
}

function StatTile({ label, value, tint, big }: { label: string; value: string; tint: string; big?: boolean }) {
  const _themeColors = useCockpitColors();
  const colors = _themeColors;
  return (
    <View style={{
      backgroundColor: tint + "18",
      borderWidth: 1,
      borderColor: tint + "55",
      borderRadius: radius.md,
      padding: 12,
      minWidth: big ? 200 : 130,
      flexGrow: big ? 2 : 1,
    }}>
      <Text style={{ color: tint, fontSize: 11, fontWeight: "800", letterSpacing: 0.5 as const }}>{label}</Text>
      <Text style={{ color: colors.text, fontSize: big ? 22 : 18, fontWeight: "800", marginTop: 4 }}>{value}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
const makeStyles = (colors: Palette) => StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: spacing.md },
  title: { color: colors.text, fontSize: 22, fontWeight: "800", letterSpacing: -0.3 },
  subtitle: { color: colors.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 2 },
  newBtn: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.primary, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 10 },
  newBtnTxt: { color: colors.onPrimary, fontSize: 14, fontWeight: "800" },
  docsRow: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 12, marginBottom: spacing.md },
  docsBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: colors.primary + "77" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  clientCard: { flexBasis: 340, flexGrow: 1, borderWidth: 1, borderRadius: radius.md, padding: 14, backgroundColor: colors.card },
  clientHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  clientName: { color: colors.text, fontSize: 17, fontWeight: "800" },
  clientKey: { color: colors.textSecondary, fontSize: 12, fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }) as any, marginTop: 2 },
  statusPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  statusPillTxt: { fontSize: 10, fontWeight: "800", letterSpacing: 0.4 },
  kv: { flexDirection: "row", justifyContent: "space-between", marginTop: 8, gap: 8 },
  kvLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 0.5 as const },
  kvValue: { color: colors.text, fontSize: 13, fontWeight: "700", flexShrink: 1, textAlign: "right" as const },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 },
  actionBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8 },
  actionBtnGhost: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1 },
  actionBtnTxt: { fontSize: 12, fontWeight: "800", letterSpacing: 0.3 },
  emptyBox: { borderStyle: "dashed" as const, borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, alignItems: "center", gap: 4, marginTop: spacing.md },

  // ----- overlays -----
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: spacing.md },
  card: { width: "100%" as const, maxWidth: 500 as any, borderRadius: radius.lg, padding: spacing.md },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: "800", marginBottom: 6 },
  formLbl: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 0.5 as const, marginTop: 10, marginBottom: 4 },
  input: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 8, color: colors.text, fontSize: 13 },
  keyBox: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 10 },
  keyText: { color: colors.primary, fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }) as any, fontSize: 12 },
  usageSheet: { width: "100%" as const, maxWidth: 900 as any, maxHeight: "92%" as any, borderRadius: radius.lg, overflow: "hidden" as const },
  usageHead: { flexDirection: "row", alignItems: "center", padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 8 },
  closeBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 15, backgroundColor: colors.card },
  monthRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  monthInput: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 6, color: colors.text, fontSize: 13 },
  statGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  h3: { color: colors.text, fontSize: 14, fontWeight: "800", letterSpacing: 0.3 as const },
  tbl: { marginTop: 8, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, overflow: "hidden" as const },
  tblHead: { backgroundColor: colors.card },
  tblRow: { flexDirection: "row", paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border },
  tblCell: { color: colors.text, fontSize: 12, paddingHorizontal: 4 },
  tblCellHead: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 0.5 as const },
});
