/**
 * AdminBillingCockpit — Admin Billing management screen (Aug 2026).
 *
 * Two-column layout:
 *  • Left: list of dealerships with wallet balance + suspended pill.
 *  • Right: detail panel for the selected dealership — wallet card,
 *           action buttons and a tabbed ledger (invoices / deposits /
 *           payments / refunds).
 *
 * All wallet mutations go through the backend endpoints introduced in
 * `/app/backend/routes/billing.py` (see the Phase 1 summary for the
 * contract). The screen intentionally keeps every mutation behind a
 * confirmation modal so the admin can never accidentally raise a
 * DEP-NNNNNN or send an invoice.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import {
  View, Text, StyleSheet, ScrollView, ActivityIndicator, TextInput,
  Modal, Pressable, Platform, Linking, type KeyboardTypeOptions, type StyleProp, type ViewStyle,
} from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { toast } from "@/src/components/feedback/toast";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch, openAuthedPdf } from "@/src/api";
import { clearUnconfirmed, isUnconfirmed, keepUnconfirmed, loadUnconfirmed, newAttemptKey, type MoneyAttempt } from "@/src/utils/moneyAttempt";
import EditDealershipDetailsModal from "@/src/components/EditDealershipDetailsModal";
import { useCockpitColors, type CockpitPalette } from "@/src/theme/cockpit";
import Banknote from "lucide-react-native/icons/banknote";
import Building from "lucide-react-native/icons/building";
import FileText from "lucide-react-native/icons/file-text";
import Printer from "lucide-react-native/icons/printer";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Undo2 from "lucide-react-native/icons/undo-2";
import Wallet2 from "lucide-react-native/icons/wallet";
import { Badge, Button, Card, EmptyState, PageHeader, Table, Tabs, sortRows, type Column, type Sort } from "@/src/features/admin-shell/ui";

type Contact = { name?: string | null; phone?: string | null; email?: string | null };

type DealerRow = {
  id: string;
  name: string;
  accounts_contact?: Contact;
  wallet_balance_zar: number;
  wallet_usage_zar: number;
  wallet_credits_zar: number;
  suspended: boolean;
  pay_in_arrears?: boolean;
  outstanding_zar?: number;
  unpaid_invoice_count?: number;
  malformed_invoice_count?: number;
  totals_complete?: boolean;
};

/** Keyset cursor the overview returns while more dealerships remain. */
type Cursor = { name: string; id: string };
type OverviewMeta = { total: number; malformed: number; orphans: number };

type Wallet = {
  balance_zar: number;
  credits_zar: number;
  usage_zar: number;
  refunds_zar: number;
  suspended: boolean;
  pay_in_arrears?: boolean;
};

type Invoice = {
  id: string;
  reference: string;
  period_label: string;
  subtotal_cents: number;
  vat_cents: number;
  total_cents: number;
  total_paid_cents: number;
  status: "outstanding" | "partial" | "paid";
  generated_at: string;
  emailed_to?: string | null;
  pdf_url?: string | null;
};

type Payment = {
  id: string;
  amount_cents: number;
  amount_zar: number;
  payment_date: string;
  bank_reference: string;
  notes?: string;
  invoice_id?: string | null;
  is_deposit?: boolean;
  recorded_at: string;
};

type Refund = {
  id: string;
  reference: string;
  amount_cents: number;
  amount_zar: number;
  refund_date: string;
  bank_reference: string;
  notes?: string;
  recorded_at: string;
};

type Summary = {
  dealership: {
    id: string; name: string; address?: string; vat_no?: string;
    company_reg_no?: string; accounts_contact?: Contact;
    pay_in_arrears?: boolean;
  };
  wallet: Wallet;
  invoices: Invoice[];
  payments: Payment[];
  refunds: Refund[];
};

const rand = (v: number | null | undefined) => {
  const n = Number(v || 0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n).toFixed(2);
  const [whole, frac] = abs.split(".");
  return `${sign}R ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}.${frac}`;
};
const cents = (c: number | null | undefined) => rand(Number(c || 0) / 100);

// ---------------------------------------------------------------------------

export default function AdminBillingCockpit() {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [rows, setRows] = useState<DealerRow[]>([]);
  const [meta, setMeta] = useState<OverviewMeta>({ total: 0, malformed: 0, orphans: 0 });
  const [next, setNext] = useState<Cursor | null>(null);
  const [refreshing, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryRefreshing, setSummaryLoading] = useState(false);
  const [tab, setTab] = useState<"invoices" | "payments" | "refunds">("invoices");
  const [sort, setSort] = useState<Sort | null>({ key: "unpaid", dir: "desc" });

  // Modals
  const [loadPaymentOpen, setLoadPaymentOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [companySettingsOpen, setCompanySettingsOpen] = useState(false);
  const [editDealerOpen, setEditDealerOpen] = useState(false);

  // No cursor: reload from the first page. A cursor: append the page after it ("Load more").
  const applyOverview = useCallback((res: any, after?: Cursor | null) => {
    const page: DealerRow[] = res?.dealerships || [];
    setRows((prev) => (after ? [...prev, ...page] : page));
    setNext(res?.next || null);
    setMeta({ total: Number(res?.total || 0), malformed: Number(res?.malformed_invoices || 0), orphans: Number(res?.orphan_invoices || 0) });
    setSelectedId((cur) => cur ?? page[0]?.id ?? null);
  }, []);
  const overviewFail = useCallback((e: any) => toast.error("Couldn't load billing overview", e), []);
  const overviewRequest = useCallback(() => apiFetch("/api/admin/billing/overview"), []);
  const overviewOpening = useLoadOnOpen(overviewRequest, { apply: applyOverview, fail: overviewFail });
  // No cursor: reload from the first page. A cursor: append the page after it ("Load more").
  const loadOverview = useCallback(async (after?: Cursor | null) => {
    setLoading(true);
    try {
      const q = after ? `?after_name=${encodeURIComponent(after.name)}&after_id=${encodeURIComponent(after.id)}` : "";
      applyOverview(await apiFetch(`/api/admin/billing/overview${q}`), after);
    } catch (e: any) {
      overviewFail(e);
    } finally {
      setLoading(false);
    }
  }, [applyOverview, overviewFail]);
  const loading = refreshing || overviewOpening;

  // Say so when the list is cut short or some invoices aren't in any total, never show them as fine.
  const notice = [
    next ? `Showing ${rows.length} of ${meta.total} dealerships.` : "",
    meta.malformed ? `${meta.malformed} unpaid invoice(s) have a missing or invalid amount and are not in the totals.` : "",
    meta.orphans ? `${meta.orphans} unpaid invoice(s) belong to no existing dealership and are in no dealer's total.` : "",
  ].filter(Boolean).join(" ");

  const summaryFail = useCallback((e: any) => toast.error("Couldn't load the dealership summary", e), []);
  const summaryRequest = useCallback(
    async () => (selectedId ? ((await apiFetch(`/api/admin/dealerships/${selectedId}/billing-summary`)) as Summary) : null),
    [selectedId]);
  const applySummary = useCallback((res: Summary | null) => { if (res) setSummary(res); }, []);
  const summaryOpening = useLoadOnOpen(summaryRequest, { apply: applySummary, fail: summaryFail });
  const loadSummary = useCallback(async (id: string) => {
    setSummaryLoading(true);
    try {
      const res = await apiFetch(`/api/admin/dealerships/${id}/billing-summary`);
      setSummary(res as Summary);
    } catch (e: any) {
      summaryFail(e);
    } finally {
      setSummaryLoading(false);
    }
  }, [summaryFail]);
  const summaryLoading = summaryRefreshing || (summaryOpening && !!selectedId);

  const dealerColumns: Column<DealerRow>[] = [
    {
      key: "name",
      label: "Dealer",
      flex: 2.2,
      sortValue: (r) => r.name.toLowerCase(),
      render: (r) => (
        <View>
          <Text numberOfLines={1} style={{ color: colors.text, fontSize: 14, fontWeight: "600" }}>{r.name}</Text>
          <Text numberOfLines={1} style={{ color: colors.textSecondary, fontSize: 12 }}>{r.accounts_contact?.email || "No accounts email"}</Text>
        </View>
      ),
    },
    {
      key: "status",
      label: "Status",
      flex: 1.2,
      sortValue: (r) => (r.suspended ? 0 : r.pay_in_arrears ? 1 : 2),
      render: (r) =>
        r.suspended ? <Badge label="Suspended" tone="danger" /> : r.pay_in_arrears ? <Badge label="Credit terms" tone="info" /> : <Badge label="Active" tone="ok" />,
    },
    {
      key: "balance",
      label: "Wallet",
      align: "right",
      sortValue: (r) => r.wallet_balance_zar,
      render: (r) => (
        <Text style={{ color: r.wallet_balance_zar <= 0 && !r.pay_in_arrears ? colors.danger : colors.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>{rand(r.wallet_balance_zar)}</Text>
      ),
    },
    {
      key: "used",
      label: "Used",
      align: "right",
      sortValue: (r) => r.wallet_usage_zar,
      render: (r) => <Text style={{ color: colors.textSecondary, fontSize: 14, fontVariant: ["tabular-nums"] }}>{rand(r.wallet_usage_zar)}</Text>,
    },
    {
      key: "unpaid",
      label: "Unpaid invoices",
      align: "right",
      flex: 1.3,
      sortValue: (r) => r.outstanding_zar ?? 0,
      render: (r) => {
        // A partial total says so: invoices with an invalid amount are not in it.
        const partial = r.totals_complete === false ? `  +${r.malformed_invoice_count ?? 0} invalid` : "";
        return (r.outstanding_zar ?? 0) > 0 ? (
          <Text style={{ color: colors.danger, fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {rand(r.outstanding_zar)}
            <Text style={{ color: colors.textSecondary, fontWeight: "400" }}>{"  (" + (r.unpaid_invoice_count ?? 0) + ")" + partial}</Text>
          </Text>
        ) : partial ? (
          <Text style={{ color: colors.danger, fontSize: 14 }}>{"Unknown" + partial}</Text>
        ) : (
          <Text style={{ color: colors.textDisabled, fontSize: 14 }}>None</Text>
        );
      },
    },
  ];

  const refreshAll = useCallback(async () => {
    await loadOverview();
    if (selectedId) await loadSummary(selectedId);
  }, [loadOverview, loadSummary, selectedId]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 32, paddingBottom: 56 }}>
    <View style={{ width: "100%" }}>
      <PageHeader
        title="Billing"
        description="Prepaid wallets, monthly invoices and payments for every dealer. Invoices are issued automatically on the 1st for the month before."
        actions={
          <>
            <Button testID="billing-company-settings-btn" icon={Building} label="Company details" onPress={() => setCompanySettingsOpen(true)} />
            <Button
              testID="billing-debtors-report-btn"
              icon={FileText}
              label="Debtors report"
              onPress={() =>
                openAuthedPdf("/api/admin/billing/debtors-report.pdf", `debtors_report_${new Date().toISOString().slice(0, 10)}.pdf`).catch((e) =>
                  toast.error("Couldn't open the debtors report", e),
                )
              }
            />
            <Button icon={RefreshCw} accessibilityLabel="Refresh" onPress={refreshAll} />
          </>
        }
      />

      {notice ? (
        <Text testID="billing-overview-notice" accessibilityLiveRegion="polite" style={[styles.muted, { marginBottom: 8 }]}>
          {notice}
        </Text>
      ) : null}
      <Card flush style={{ marginBottom: 20 }} testID="billing-dealer-table">
        {loading && !rows.length ? (
          <ActivityIndicator style={{ margin: 24 }} color={colors.textSecondary} />
        ) : rows.length === 0 ? (
          <EmptyState icon={Wallet2} title="No dealers yet" detail="Dealers appear here once they are added under Dealers." />
        ) : (
          <ScrollView style={{ maxHeight: 360 }}>
            <Table
              columns={dealerColumns}
              rows={sortRows(rows, dealerColumns, sort)}
              rowKey={(r) => r.id}
              rowTestID={(r) => `billing-row-${r.id}`}
              sort={sort}
              onSort={setSort}
              onRowPress={(r) => setSelectedId(r.id)}
              selectedKey={selectedId}
            />
          </ScrollView>
        )}
        {next ? (
          <View style={{ padding: 12, alignItems: "center" }}>
            <Button testID="billing-load-more" label="Load more" loading={loading} disabled={loading} onPress={() => loadOverview(next)} />
          </View>
        ) : null}
      </Card>

      <View style={styles.body}>
        {/* RIGHT — detail panel */}
        <View style={styles.rightCol}>
          {summaryLoading ? (
            <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} />
          ) : !summary ? (
            <EmptyState icon={Wallet2} title="Select a dealer" detail="Pick a dealer in the table to see its wallet, invoices and payments." />
          ) : (
            <View>
              {/* Wallet card */}
              <View style={styles.walletCard}>
                <View style={{ flex: 1 }}>
                  <View style={styles.walletTitleRow}>
                    <Text style={styles.walletDealer}>{summary.dealership.name}</Text>
                    <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <ArrearsToggle
                        dealershipId={summary.dealership.id}
                        value={!!summary.dealership.pay_in_arrears}
                        onChanged={refreshAll}
                        styles={styles}
                        colors={colors}
                      />
                      <TouchableOpacity
                        testID="edit-dealership-btn"
                        style={styles.editDealerBtn}
                        onPress={() => setEditDealerOpen(true)}
                      >
                        <Ionicons name="create-outline" size={13} color={colors.text} />
                        <Text style={styles.editDealerBtnText}>Edit dealer</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                  <Text style={styles.walletMeta}>
                    {(summary.dealership.accounts_contact?.email) || "No accounts email on file"}
                  </Text>
                  <View style={styles.walletKpiRow}>
                    <WalletKpi label="Balance" value={rand(summary.wallet.balance_zar)} tone={summary.wallet.suspended ? "danger" : "primary"} styles={styles} />
                    <WalletKpi label="Deposits" value={rand(summary.wallet.credits_zar)} styles={styles} />
                    <WalletKpi label="Usage" value={rand(summary.wallet.usage_zar)} styles={styles} />
                    <WalletKpi label="Refunds" value={rand(summary.wallet.refunds_zar)} styles={styles} />
                  </View>
                  {summary.dealership.pay_in_arrears ? (
                    <View style={styles.arrearsBanner}>
                      <Ionicons name="hourglass-outline" size={13} color={colors.info} />
                      <Text style={styles.arrearsBannerText}>
                        Credit terms — this dealer can operate without a positive balance and is billed monthly in arrears.
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Action buttons */}
              <View style={styles.actionRow}>
                <Button testID="btn-load-payment" icon={Banknote} label="Record payment" variant="primary" onPress={() => setLoadPaymentOpen(true)} />
                <Button testID="btn-refund" icon={Undo2} label="Refund" onPress={() => setRefundOpen(true)} />
                <Button
                  testID="btn-statement"
                  icon={Printer}
                  label="Statement"
                  onPress={() =>
                    openAuthedPdf(
                      `/api/admin/dealerships/${summary.dealership.id}/statement.pdf`,
                      `statement_${summary.dealership.name.replace(/\s+/g, "_")}.pdf`,
                    ).catch((e) => toast.error("Couldn't open the statement", e))
                  }
                />
              </View>

              <Tabs
                label="Billing records"
                value={tab}
                onChange={setTab}
                options={[
                  { value: "invoices", label: "Invoices", count: summary.invoices.length },
                  { value: "payments", label: "Payments", count: summary.payments.length },
                  { value: "refunds", label: "Refunds", count: summary.refunds.length },
                ]}
              />

              {tab === "invoices" && (
                <InvoiceLedger
                  invoices={summary.invoices}
                  dealershipId={summary.dealership.id}
                  onResent={refreshAll}
                  styles={styles}
                  colors={colors}
                />
              )}
              {tab === "payments" && (
                <LedgerList
                  rows={summary.payments.map((p) => ({
                    key: p.id,
                    line1: `${p.bank_reference || "(no ref)"} · ${p.invoice_id ? "Invoice payment" : "Deposit top-up"}`,
                    line2: `${p.payment_date}${p.notes ? ` · ${p.notes}` : ""}`,
                    amount: cents(p.amount_cents),
                  }))}
                  styles={styles}
                  emptyText="No payments recorded yet."
                />
              )}
              {tab === "refunds" && (
                <LedgerList
                  rows={summary.refunds.map((r) => ({
                    key: r.id,
                    line1: `${r.reference} · ${r.bank_reference || "(no ref)"}`,
                    line2: `${r.refund_date}${r.notes ? ` · ${r.notes}` : ""}`,
                    amount: cents(r.amount_cents),
                  }))}
                  styles={styles}
                  emptyText="No refunds recorded yet."
                />
              )}
            </View>
          )}
        </View>
      </View>

      {/* Modals */}
      {summary && (
        <>
          <LoadPaymentModal
            open={loadPaymentOpen}
            onClose={() => setLoadPaymentOpen(false)}
            dealership={summary.dealership}
            invoices={summary.invoices}
            onSaved={refreshAll}
            colors={colors}
            styles={styles}
          />
          <RefundModal
            open={refundOpen}
            onClose={() => setRefundOpen(false)}
            dealership={summary.dealership}
            onSaved={refreshAll}
            colors={colors}
            styles={styles}
          />
          <EditDealershipDetailsModal
            open={editDealerOpen}
            onClose={() => setEditDealerOpen(false)}
            dealership={summary.dealership as any}
            onSaved={refreshAll}
          />
        </>
      )}
      <CompanySettingsModal
        open={companySettingsOpen}
        onClose={() => setCompanySettingsOpen(false)}
        colors={colors}
        styles={styles}
      />
    </View>
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------
function WalletKpi({ label, value, tone, styles }: { label: string; value: string; tone?: "primary" | "danger"; styles: any }) {
  return (
    <View style={[styles.kpi, tone === "danger" && styles.kpiDanger]}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={[styles.kpiValue, tone === "danger" && styles.kpiValueDanger]}>{value}</Text>
    </View>
  );
}

function ActionButton({ icon, label, onPress, colors, styles, testID, primary }: any) {
  const iconColor = primary ? colors.onPrimary : colors.text;
  return (
    <TouchableOpacity
      testID={testID}
      style={[styles.actionBtn, primary && styles.actionBtnPrimary]}
      onPress={onPress}
    >
      <Ionicons name={icon} size={14} color={iconColor} />
      <Text style={[styles.actionBtnText, primary && styles.actionBtnTextPrimary]}>{label}</Text>
    </TouchableOpacity>
  );
}

function ArrearsToggle({ dealershipId, value, onChanged, styles, colors }: {
  dealershipId: string; value: boolean; onChanged: () => void; styles: any; colors: any;
}) {
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState(value);
  const [seenValue, setSeenValue] = useState(value);
  if (value !== seenValue) {
    setSeenValue(value);
    setLocal(value);
  }
  const flip = async () => {
    if (busy) return;
    const target = !local;
    // Ask before granting credit terms — this is a business/finance
    // decision, not a UI convenience toggle.
    const confirmMsg = target
      ? "Grant credit terms? This dealer will be able to submit valuations and order VIN reports without a positive balance. They will be invoiced in arrears at month-end."
      : "Revoke credit terms? Once revoked, the dealer must maintain a positive wallet balance again to keep operating.";
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (!window.confirm(confirmMsg)) return;
    }
    setBusy(true);
    setLocal(target);
    try {
      await apiFetch(`/api/admin/dealerships/${dealershipId}/billing-terms`, {
        method: "PATCH",
        body: JSON.stringify({ pay_in_arrears: target }),
      });
      onChanged();
    } catch (e: any) {
      setLocal(!target);
      toast.error("Couldn't update the payment terms", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <TouchableOpacity
      testID="arrears-toggle"
      onPress={flip}
      disabled={busy}
      style={[styles.arrearsToggle, local && styles.arrearsToggleOn, busy && { opacity: 0.5 }]}
    >
      <View style={[styles.arrearsKnob, local && styles.arrearsKnobOn]} />
      <Text style={[styles.arrearsToggleText, local && styles.arrearsToggleTextOn]}>
        {local ? "Credit terms on" : "Credit terms off"}
      </Text>
    </TouchableOpacity>
  );
}

function LedgerList({ rows, styles, emptyText }: { rows: any[]; styles: any; emptyText: string }) {
  if (rows.length === 0) return <Text style={[styles.muted, { marginTop: spacing.md }]}>{emptyText}</Text>;
  return (
    <View style={{ marginTop: spacing.sm }}>
      {rows.map((r) => (
        <View key={r.key} style={styles.ledgerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.ledgerLine1}>{r.line1}</Text>
            <Text style={styles.ledgerLine2}>{r.line2}</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={styles.ledgerAmount}>{r.amount}</Text>
            {r.right ? (
              <TouchableOpacity onPress={() => openPdf(r.right.url)}>
                <Text style={styles.ledgerLink}>{r.right.label}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

function openPdf(url: string) {
  if (!url) return;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.open(url, "_blank");
  } else {
    Linking.openURL(url).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Modals — one per action. Each posts to the corresponding backend endpoint.
// ---------------------------------------------------------------------------
function InvoiceLedger({ invoices, dealershipId, onResent, styles, colors }: {
  invoices: Invoice[]; dealershipId: string; onResent: () => void; styles: any; colors: any;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const resend = async (inv: Invoice) => {
    setBusyId(inv.id);
    try {
      const res = await apiFetch(
        `/api/admin/dealerships/${dealershipId}/invoices/${inv.id}/resend-email`,
        { method: "POST", body: "{}" },
      );
      toast.success("Invoice email sent", `Emailed to ${res?.emailed_to || "accounts contact"}.`);
      onResent();
    } catch (e: any) {
      toast.error("Couldn't resend the invoice email", e);
    } finally {
      setBusyId(null);
    }
  };
  if (invoices.length === 0) {
    return <Text style={[styles.muted, { marginTop: spacing.md }]}>No invoices generated yet. They will appear here automatically on the 1st of each month.</Text>;
  }
  return (
    <View style={{ marginTop: spacing.sm }}>
      {invoices.map((i) => (
        <View key={i.id} style={styles.ledgerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.ledgerLine1}>{i.reference} · {i.period_label}</Text>
            <Text style={styles.ledgerLine2}>
              Emailed: {i.emailed_to || "not sent"} · Status: {i.status}
              {i.total_paid_cents ? `  · Paid: ${cents(i.total_paid_cents)}` : ""}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end", gap: 4 }}>
            <Text style={styles.ledgerAmount}>{cents(i.total_cents)}</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <TouchableOpacity
                testID={`invoice-pdf-${i.reference}`}
                onPress={() => openAuthedPdf(
                  `/api/admin/dealerships/${dealershipId}/invoices/${i.id}.pdf`,
                  `invoice_${i.reference}.pdf`,
                ).catch((e) => toast.error("Couldn't open the invoice PDF", e))}
              >
                <Text style={styles.ledgerLink}>PDF</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID={`resend-invoice-${i.reference}`}
                onPress={() => resend(i)}
                disabled={busyId === i.id}
              >
                <Text style={[styles.ledgerLink, busyId === i.id && { opacity: 0.4 }]}>
                  {busyId === i.id ? "Sending…" : "Resend email"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

function useForm<T extends Record<string, any>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof T, v: any) => setValues((s) => ({ ...s, [k]: v }));
  return { values, setValues, set, busy, setBusy };
}

type PaymentBody = { amount_zar: number; payment_date: string; bank_reference: string; notes?: string; invoice_id?: string; is_deposit?: boolean };
type RefundBody = { amount_zar: number; refund_date: string; bank_reference: string; notes?: string };

// The same payment or refund as the server compares them (notes don't count) reuses the unconfirmed key.
const samePayment = (a: PaymentBody, b: PaymentBody) =>
  JSON.stringify([a.amount_zar, a.payment_date, a.bank_reference.trim(), a.invoice_id || null, !!a.is_deposit]) ===
  JSON.stringify([b.amount_zar, b.payment_date, b.bank_reference.trim(), b.invoice_id || null, !!b.is_deposit]);
const sameRefund = (a: RefundBody, b: RefundBody) =>
  JSON.stringify([a.amount_zar, a.refund_date, a.bank_reference.trim()]) ===
  JSON.stringify([b.amount_zar, b.refund_date, b.bank_reference.trim()]);
const UNCONFIRMED_MESSAGE = "The server didn't confirm this. Save again (now or later): it won't be recorded twice.";
const RESUMED_MESSAGE = "A previous attempt didn't get an answer from the server. Save it again to finish: it won't be recorded twice.";

/** What actually happened, from the server's answer (#37 RR-15). */
function paymentOutcome(res: any, allocation: "invoice" | "deposit") {
  if (res?.duplicate) return "This payment was already recorded; nothing was added.";
  if (allocation === "deposit") return "Deposit top-up applied to the wallet.";
  const email: Record<string, string> = {
    sent: "The invoice was updated and e-mailed to the dealer's accounts contact.",
    failed: "The invoice was updated, but the e-mail to the dealer failed. It is retried automatically.",
    no_accounts_contact: "The invoice was updated. The dealership has no accounts e-mail, so nothing was sent.",
    email_not_configured: "The invoice was updated. E-mail is not configured, so nothing was sent.",
  };
  return email[res?.invoice_email] || "The invoice was updated.";
}

function LoadPaymentModal({ open, onClose, dealership, invoices, onSaved, colors, styles }: any) {
  // "invoice" allocation is the default because in the new billing
  // model an admin is almost always recording a payment against a
  // specific auto-generated invoice. Top-ups happen but are rarer.
  const outstanding = (invoices as Invoice[]).filter((i) => i.status !== "paid");
  const { values, set, setValues, busy, setBusy } = useForm({
    amount_zar: "", payment_date: new Date().toISOString().slice(0, 10),
    bank_reference: "", notes: "",
    allocation: (outstanding.length > 0 ? "invoice" : "deposit") as "invoice" | "deposit",
    invoice_id: outstanding[0]?.id || "",
  });
  // A retry never records the payment twice; an unconfirmed attempt is offered again (src/utils/moneyAttempt).
  const pendingStore = `billing.pending_payment.${dealership?.id}`;
  const payKey = useRef("");
  const pending = useRef<MoneyAttempt<PaymentBody> | null>(null);
  useEffect(() => {
    if (!open) return;
    payKey.current = newAttemptKey();
    pending.current = null;
    const first = outstanding[0]?.id || "";
    setValues({
      amount_zar: "", payment_date: new Date().toISOString().slice(0, 10),
      bank_reference: "", notes: "",
      allocation: first ? "invoice" : "deposit",
      invoice_id: first,
    });
    loadUnconfirmed<PaymentBody>(pendingStore).then((p) => {
      if (!p) return;
      pending.current = p;
      setValues({
        amount_zar: String(p.body.amount_zar), payment_date: p.body.payment_date, bank_reference: p.body.bank_reference,
        notes: p.body.notes || "", allocation: p.body.invoice_id ? "invoice" : "deposit", invoice_id: p.body.invoice_id || "",
      });
      toast.warning("Payment not confirmed", RESUMED_MESSAGE);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = async () => {
    const amt = parseFloat(values.amount_zar);
    if (!amt || amt <= 0) { toast.warning("Enter a valid amount", "The amount must be more than R0."); return; }
    if (!values.bank_reference) { toast.warning("Bank reference required", "Enter the reference shown on the bank statement."); return; }
    if (values.allocation === "invoice" && !values.invoice_id) {
      toast.warning("Choose an invoice", "Pick the invoice this payment settles, or switch to 'Top-up Deposit'.");
      return;
    }
    setBusy(true);
    const body: PaymentBody = {
      amount_zar: amt,
      payment_date: values.payment_date,
      bank_reference: values.bank_reference,
      notes: values.notes,
      ...(values.allocation === "invoice" ? { invoice_id: values.invoice_id } : { is_deposit: true }),
    };
    const key = pending.current && samePayment(pending.current.body, body) ? pending.current.key : payKey.current;
    try {
      const res = await apiFetch(`/api/admin/dealerships/${dealership.id}/payments`, {
        method: "POST", body: JSON.stringify(body), headers: { "Idempotency-Key": key },
      });
      await clearUnconfirmed(pendingStore);
      onSaved(); onClose();
      toast.success("Payment recorded", paymentOutcome(res, values.allocation));
    } catch (e: any) {
      if (isUnconfirmed(e)) {
        await keepUnconfirmed(pendingStore, { key, body });
        toast.warning("Payment not confirmed", UNCONFIRMED_MESSAGE);
      } else {
        await clearUnconfirmed(pendingStore);
        pending.current = null;
        toast.error("Couldn't record the payment", e);
      }
    } finally { setBusy(false); }
  };
  return (
    <MinimalModal open={open} onClose={onClose} title="Record Payment (received EFT)" styles={styles}>
      <Text style={styles.formHint}>
        Every payment must be allocated. Either settle an existing invoice, or record it as a standalone deposit top-up against the wallet.
      </Text>
      <FormField label="Amount (R)" value={values.amount_zar} onChangeText={(v) => set("amount_zar", v)} keyboardType="decimal-pad" styles={styles} />
      <FormField label="Payment date (YYYY-MM-DD)" value={values.payment_date} onChangeText={(v) => set("payment_date", v)} styles={styles} />
      <FormField label="Bank reference" value={values.bank_reference} onChangeText={(v) => set("bank_reference", v)} styles={styles} placeholder="e.g. FNB EFT-9812" />
      <FormField label="Notes (optional)" value={values.notes} onChangeText={(v) => set("notes", v)} multiline styles={styles} />
      <Text style={styles.formLabel}>Allocate to</Text>
      <View style={styles.pillRow}>
        <TouchableOpacity
          testID="allocation-invoice"
          style={[styles.pill, values.allocation === "invoice" && styles.pillActive]}
          onPress={() => set("allocation", "invoice")}
        >
          <Text style={[styles.pillText, values.allocation === "invoice" && styles.pillTextActive]}>Invoice</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID="allocation-deposit"
          style={[styles.pill, values.allocation === "deposit" && styles.pillActive]}
          onPress={() => set("allocation", "deposit")}
        >
          <Text style={[styles.pillText, values.allocation === "deposit" && styles.pillTextActive]}>Top-up deposit</Text>
        </TouchableOpacity>
      </View>
      {values.allocation === "invoice" && (
        <ChoiceList
          label="Select the invoice this payment settles"
          items={outstanding.length === 0
            ? []
            : outstanding.map((i) => ({ id: i.id, label: `${i.reference} — ${i.period_label} — ${cents(i.total_cents)} — ${i.status}${i.total_paid_cents ? ` (paid ${cents(i.total_paid_cents)})` : ""}` }))
          }
          value={values.invoice_id}
          onChange={(v) => set("invoice_id", v)}
          styles={styles}
        />
      )}
      {values.allocation === "deposit" && (
        <Text style={[styles.formHint, { marginTop: 4 }]}>
          This payment will credit the dealership wallet as a top-up. Use this only if the dealer is pre-funding ahead of the month-end invoice.
        </Text>
      )}
      <PrimaryButton testID="load-payment-submit" label={busy ? "Saving…" : "Record Payment"} onPress={save} disabled={busy} styles={styles} />
    </MinimalModal>
  );
}

function RefundModal({ open, onClose, dealership, onSaved, colors, styles }: any) {
  const { values, set, setValues, busy, setBusy } = useForm({
    amount_zar: "", refund_date: new Date().toISOString().slice(0, 10), bank_reference: "", notes: "",
  });
  // A retry never records the refund twice; an unconfirmed attempt is offered again (#37 RR-10).
  const pendingStore = `billing.pending_refund.${dealership?.id}`;
  const refundKey = useRef("");
  const pending = useRef<MoneyAttempt<RefundBody> | null>(null);
  useEffect(() => {
    if (!open) return;
    refundKey.current = newAttemptKey();
    pending.current = null;
    setValues({ amount_zar: "", refund_date: new Date().toISOString().slice(0, 10), bank_reference: "", notes: "" });
    loadUnconfirmed<RefundBody>(pendingStore).then((p) => {
      if (!p) return;
      pending.current = p;
      setValues({ amount_zar: String(p.body.amount_zar), refund_date: p.body.refund_date,
                  bank_reference: p.body.bank_reference, notes: p.body.notes || "" });
      toast.warning("Refund not confirmed", RESUMED_MESSAGE);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = async () => {
    const amt = parseFloat(values.amount_zar);
    if (!amt || amt <= 0) { toast.warning("Enter a valid amount", "The amount must be more than R0."); return; }
    setBusy(true);
    const body: RefundBody = { amount_zar: amt, refund_date: values.refund_date, bank_reference: values.bank_reference, notes: values.notes };
    const key = pending.current && sameRefund(pending.current.body, body) ? pending.current.key : refundKey.current;
    try {
      const res = await apiFetch(`/api/admin/dealerships/${dealership.id}/deposit-refund`, {
        method: "POST", body: JSON.stringify(body), headers: { "Idempotency-Key": key },
      });
      await clearUnconfirmed(pendingStore);
      onSaved(); onClose();
      if (res?.duplicate) toast.success("Refund recorded", "This refund was already recorded; nothing was added.");
    } catch (e: any) {
      if (isUnconfirmed(e)) {
        await keepUnconfirmed(pendingStore, { key, body });
        toast.warning("Refund not confirmed", UNCONFIRMED_MESSAGE);
      } else {
        await clearUnconfirmed(pendingStore);
        pending.current = null;
        toast.error("Couldn't record the refund", e);
      }
    } finally { setBusy(false); }
  };
  return (
    <MinimalModal open={open} onClose={onClose} title="Refund Deposit" styles={styles}>
      <FormField label="Amount (R)" value={values.amount_zar} onChangeText={(v) => set("amount_zar", v)} keyboardType="decimal-pad" styles={styles} />
      <FormField label="Refund date (YYYY-MM-DD)" value={values.refund_date} onChangeText={(v) => set("refund_date", v)} styles={styles} />
      <FormField label="Bank reference" value={values.bank_reference} onChangeText={(v) => set("bank_reference", v)} styles={styles} />
      <FormField label="Notes (optional)" value={values.notes} onChangeText={(v) => set("notes", v)} multiline styles={styles} />
      <PrimaryButton testID="refund-submit" label={busy ? "Saving…" : "Record Refund"} onPress={save} disabled={busy} styles={styles} />
    </MinimalModal>
  );
}


function CompanySettingsModal({ open, onClose, colors, styles }: any) {
  const [values, setValues] = useState<any>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const res = await apiFetch("/api/admin/company-settings");
        setValues(res?.settings || {});
      } catch (e: any) { toast.error("Couldn't load the company details", e); }
    })();
  }, [open]);
  const set = (k: string, v: any) => setValues((s: any) => ({ ...s, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      await apiFetch("/api/admin/company-settings", { method: "PUT", body: JSON.stringify(values) });
      onClose();
      toast.success("Saved", "Company details updated. New invoices and deposit requests will use these details.");
    } catch (e: any) { toast.error("Couldn't save the company details", e); }
    finally { setBusy(false); }
  };  return (
    <MinimalModal open={open} onClose={onClose} title="Company Details (invoice issuer)" styles={styles} wide>
      <Text style={styles.formHint}>
        These details appear on every deposit request, invoice and statement PDF. Bank details are printed in the footer for EFT payments.
      </Text>
      <FormField label="Trading name" value={values.trading_name} onChangeText={(v) => set("trading_name", v)} styles={styles} />
      <FormField label="Legal name" value={values.legal_name} onChangeText={(v) => set("legal_name", v)} styles={styles} />
      <View style={{ flexDirection: "row", gap: 10 }}>
        <FormField label="Registration No." value={values.registration_number} onChangeText={(v) => set("registration_number", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="VAT No." value={values.vat_number} onChangeText={(v) => set("vat_number", v)} styles={styles} style={{ flex: 1 }} />
      </View>
      <FormField label="Address line 1" value={values.address_line1} onChangeText={(v) => set("address_line1", v)} styles={styles} />
      <FormField label="Address line 2" value={values.address_line2} onChangeText={(v) => set("address_line2", v)} styles={styles} />
      <View style={{ flexDirection: "row", gap: 10 }}>
        <FormField label="City" value={values.city} onChangeText={(v) => set("city", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Postal code" value={values.postal_code} onChangeText={(v) => set("postal_code", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Country" value={values.country} onChangeText={(v) => set("country", v)} styles={styles} style={{ flex: 1 }} />
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <FormField label="Email" value={values.email} onChangeText={(v) => set("email", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Phone" value={values.phone} onChangeText={(v) => set("phone", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Website" value={values.website} onChangeText={(v) => set("website", v)} styles={styles} style={{ flex: 1 }} />
      </View>
      <Text style={[styles.formLabel, { marginTop: spacing.md }]}>Banking details</Text>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <FormField label="Bank" value={values.bank_name} onChangeText={(v) => set("bank_name", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Account name" value={values.bank_account_name} onChangeText={(v) => set("bank_account_name", v)} styles={styles} style={{ flex: 1 }} />
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <FormField label="Account No." value={values.bank_account_number} onChangeText={(v) => set("bank_account_number", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="Branch code" value={values.bank_branch_code} onChangeText={(v) => set("bank_branch_code", v)} styles={styles} style={{ flex: 1 }} />
        <FormField label="SWIFT" value={values.bank_swift} onChangeText={(v) => set("bank_swift", v)} styles={styles} style={{ flex: 1 }} />
      </View>
      <FormField label="VAT rate (%)" value={String(values.vat_rate_percent ?? 15)} onChangeText={(v) => set("vat_rate_percent", parseFloat(v) || 0)} keyboardType="decimal-pad" styles={styles} />
      <PrimaryButton testID="company-settings-submit" label={busy ? "Saving…" : "Save"} onPress={save} disabled={busy} styles={styles} />
    </MinimalModal>
  );
}

// ---------------------------------------------------------------------------
// Modal & form primitives
// ---------------------------------------------------------------------------
function MinimalModal({ open, onClose, title, children, styles, wide }: any) {
  const colors = useCockpitColors();
  return (
    <PopupModal visible={open} transparent onRequestClose={onClose}>
      <Pressable style={styles.modalBg} onPress={onClose}>
        <Pressable style={[styles.modalCard, wide && { width: "min(720px, 92vw)" as any }]} onPress={(e: any) => e.stopPropagation && e.stopPropagation()}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{title}</Text>
            <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={18} color={colors.text} /></TouchableOpacity>
          </View>
          <ScrollView>{children}</ScrollView>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}

type CockpitStyles = ReturnType<typeof makeStyles>;

type FormFieldProps = {
  label: string;
  value: unknown;
  onChangeText: (text: string) => void;
  keyboardType?: KeyboardTypeOptions;
  multiline?: boolean;
  placeholder?: string;
  styles: CockpitStyles;
  style?: StyleProp<ViewStyle>;
};

function FormField({ label, value, onChangeText, keyboardType, multiline, placeholder, styles, style }: FormFieldProps) {
  const colors = useCockpitColors();
  return (
    <View style={[{ marginBottom: 10 }, style]}>
      <Text style={styles.formLabel}>{label}</Text>
      <TextInput
        style={[styles.formInput, multiline && { minHeight: 60, textAlignVertical: "top" }]}
        value={value == null ? "" : String(value)}
        onChangeText={onChangeText}
        keyboardType={keyboardType || "default"}
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
        multiline={!!multiline}
      />
    </View>
  );
}

type ChoiceListProps = {
  label: string;
  items: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  styles: CockpitStyles;
};

function ChoiceList({ label, items, value, onChange, styles }: ChoiceListProps) {
  const colors = useCockpitColors();
  return (
    <View style={{ marginTop: 6 }}>
      <Text style={styles.formLabel}>{label}</Text>
      <ScrollView style={{ maxHeight: 160 }}>
        {items.length === 0 ? (
          <Text style={styles.muted}>Nothing to match.</Text>
        ) : items.map((it) => (
          <TouchableOpacity
            key={it.id}
            style={[styles.choiceRow, value === it.id && styles.choiceRowActive]}
            onPress={() => onChange(value === it.id ? "" : it.id)}
          >
            <Ionicons name={value === it.id ? "radio-button-on" : "radio-button-off"} size={14} color={colors.text} />
            <Text style={styles.choiceRowText}>{it.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}

function PrimaryButton({ label, onPress, disabled, styles, testID }: any) {
  return (
    <TouchableOpacity
      testID={testID}
      style={[styles.primaryBtn, disabled && { opacity: 0.6 }]}
      onPress={onPress}
      disabled={disabled}
    >
      <Text style={styles.primaryBtnText}>{label}</Text>
    </TouchableOpacity>
  );
}

// ---------------------------------------------------------------------------
// Batch C1a — Web admin cockpit charcoal palette. Colours below are hard-
// coded to the COCKPIT constants so the Billing cockpit renders identically
// to the retoned WebAdminDashboard regardless of the user's theme choice.
// Mobile/native paths do not reach this screen; the module is only rendered
// behind `Platform.OS === "web" && isAdmin`.

// Semantic status tokens tuned for the charcoal palette.

const makeStyles = (colors: CockpitPalette) =>
  StyleSheet.create({
    root: { flex: 1, padding: spacing.md, backgroundColor: colors.bg },
    headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.md },
    title: { color: colors.text, fontSize: 16, fontWeight: "800", letterSpacing: 0.5, fontFamily: fonts.body },
    subtitle: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    secondaryBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
    secondaryBtnText: { color: colors.text, fontSize: 12, fontWeight: "700" },
    body: { gap: spacing.md },
    leftCol: { width: 320, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
    rightCol: {},
    colHeader: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 0.8, marginBottom: spacing.sm },
    dealerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: 10, borderRadius: radius.md, marginBottom: 6 },
    dealerRowActive: { backgroundColor: colors.cardElev, borderLeftWidth: 3, borderLeftColor: colors.text },
    dealerRowName: { color: colors.text, fontSize: 13, fontWeight: "700" },
    dealerRowMeta: { color: colors.textSecondary, fontSize: 11, marginTop: 1 },
    suspendedPill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: colors.dangerBg, borderWidth: 1, borderColor: colors.danger },
    suspendedPillText: { color: colors.danger, fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
    activePill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: colors.okBg, borderWidth: 1, borderColor: colors.ok },
    activePillText: { color: colors.ok, fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
    creditPill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: colors.infoBg, borderWidth: 1, borderColor: colors.info },
    creditPillText: { color: colors.info, fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
    arrearsToggle: {
      flexDirection: "row", alignItems: "center", gap: 6,
      paddingVertical: 4, paddingHorizontal: 8,
      borderRadius: radius.pill, borderWidth: 1,
      borderColor: colors.border, backgroundColor: colors.card,
    },
    arrearsToggleOn: { borderColor: colors.info, backgroundColor: colors.infoBg },
    arrearsToggleText: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 0.4 },
    arrearsToggleTextOn: { color: colors.info },
    arrearsKnob: {
      width: 10, height: 10, borderRadius: 5,
      backgroundColor: colors.textDisabled,
    },
    arrearsKnobOn: { backgroundColor: colors.info },
    arrearsBanner: {
      flexDirection: "row", alignItems: "flex-start", gap: 6,
      marginTop: spacing.sm, padding: 8,
      borderRadius: radius.md, borderWidth: 1,
      borderColor: colors.info, backgroundColor: colors.infoBg,
    },
    arrearsBannerText: { flex: 1, color: colors.info, fontSize: 11, lineHeight: 15, fontWeight: "600" },
    muted: { color: colors.textSecondary, fontSize: 12 },
    emptyRight: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8 },
    // walletCard sits inside rightCol (colors.card). Dropping it to
    // colors.bg gives the nested card contrast against its parent.
    walletCard: { flexDirection: "row", padding: spacing.md, backgroundColor: colors.bg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, marginBottom: spacing.md },
    walletTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing.sm,
    },
    editDealerBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingVertical: 4,
      paddingHorizontal: 8,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.text + "55",
      backgroundColor: "transparent",
    },
    editDealerBtnText: {
      color: colors.text,
      fontSize: 11,
      fontWeight: "800",
      letterSpacing: 0.3,
    },
    walletDealer: { color: colors.text, fontSize: 15, fontWeight: "800" },
    walletMeta: { color: colors.textSecondary, fontSize: 12, marginTop: 2, marginBottom: spacing.md },
    autoInvoiceHint: {
      color: colors.textSecondary,
      fontSize: 11,
      fontStyle: "italic",
      marginTop: -6,
      marginBottom: spacing.sm,
      lineHeight: 16,
    },
    walletKpiRow: { flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" },
    kpi: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, minWidth: 130 },
    kpiDanger: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
    kpiLabel: { color: colors.textSecondary, fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
    kpiValue: { color: colors.text, fontSize: 16, fontWeight: "800", marginTop: 2 },
    kpiValueDanger: { color: colors.danger },
    actionRow: { flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: spacing.md },
    actionBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
    // Primary CTA is inverted: ivory ground with #111 text (matches
    // Batch A/B pattern established in WebAdminDashboard).
    actionBtnPrimary: { backgroundColor: colors.text, borderColor: colors.text },
    actionBtnText: { color: colors.text, fontSize: 12, fontWeight: "700" },
    actionBtnTextPrimary: { color: colors.onPrimary },
    tabsRow: {
      flexDirection: "row",
      gap: 6,
      marginTop: spacing.sm,
      marginBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingBottom: 6,
    },
    tabBtn: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: radius.md },
    tabBtnActive: { backgroundColor: colors.text },
    tabBtnText: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
    tabBtnTextActive: { color: colors.onPrimary },
    ledgerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
    ledgerLine1: { color: colors.text, fontSize: 13, fontWeight: "700" },
    ledgerLine2: { color: colors.textSecondary, fontSize: 11, marginTop: 1 },
    ledgerAmount: { color: colors.text, fontSize: 13, fontWeight: "800" },
    ledgerLink: { color: colors.info, fontSize: 11, fontWeight: "700", marginTop: 2 },
    modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: spacing.md },
    modalCard: { width: "min(520px, 92vw)" as any, maxHeight: "85vh" as any, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
    modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.sm },
    modalTitle: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: 0.4 },
    formLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.4, marginBottom: 3 },
    formInput: { color: colors.text, fontSize: 13, paddingVertical: 8, paddingHorizontal: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
    formHint: { color: colors.textSecondary, fontSize: 11, lineHeight: 16, marginBottom: spacing.sm, fontStyle: "italic" },
    pillRow: { flexDirection: "row", gap: 6, marginBottom: 8 },
    pill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
    pillActive: { backgroundColor: colors.text, borderColor: colors.text },
    pillText: { fontSize: 10, fontWeight: "800", letterSpacing: 0.4, color: colors.textSecondary },
    pillTextActive: { color: colors.onPrimary },
    choiceRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 8, borderRadius: radius.md },
    choiceRowActive: { backgroundColor: colors.cardElev },
    choiceRowText: { color: colors.text, fontSize: 12, flex: 1 },
    primaryBtn: { marginTop: spacing.md, alignItems: "center", justifyContent: "center", paddingVertical: 12, paddingHorizontal: spacing.md, borderRadius: radius.md, backgroundColor: colors.text },
    primaryBtnText: { color: colors.onPrimary, fontSize: 14, fontWeight: "800", letterSpacing: 0.3 },
  });
