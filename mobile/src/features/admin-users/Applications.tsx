/** Cockpit > Accounts (#1081): pending access requests, a page at a time. Moved here from the old Dealers screen.
 * A full dealer application (#968) is marked and opens its details here, read from the admin onboarding route.
 * Each one is accepted (its dealership and dealer account made from it) or declined with a reason (#724), or marked
 * "Needs information" with a question the applicant answers from an emailed link; questions and answers stay on it. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { useDialog, type Dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { LABELS } from "@/src/redesign/onboarding/model";
import { Badge, Button, PageHeader, Tabs, useAdminUi } from "../admin-shell/ui";
import { useStepUp } from "../admin-shell/useStepUp";
import { useRead, useSearch } from "./access";
import { openAcceptApplication, openDeclineApplication, openRequestInfo, type Applicant } from "./ApplicationDecision";
import { SearchBox } from "./SearchBox";
import { DocumentList, type FiledDocument } from "./VerificationDocuments";
import { adminTime } from "@/src/features/admin-shell/dates";

type Application = Applicant & {
  mobile: string; province: string; status: string; created_at: string; referral_code?: string; full_application?: boolean;
  answered?: boolean; has_account?: boolean; decided_at?: string | null; decline_reason?: string | null;
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function shown(value: unknown) {
  if (Array.isArray(value)) return value.join("; ") || "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value === null || value === undefined || value === "" ? "Not supplied" : String(value);
}

/** Accept and Decline, for a row or an open application. The dialogs belong to the Applications page, which stays
 * mounted while a row leaves the list or the open application closes, so the one-time password stays on screen. */
function Decide({ dlg, applicant, decided, size }: { dlg: Dialog; applicant: Application; decided: () => void; size?: "small" }) {
  const stepUp = useStepUp();
  const [checking, setChecking] = useState(false);
  /** Asked before the form opens: the check makes a new session, and that would close the form. */
  const accept = async () => {
    setChecking(true);
    const ready = await stepUp.ready();
    setChecking(false);
    if (ready) void openAcceptApplication(dlg, applicant, decided);
  };
  return <>
    <Button size={size} label="Decline" variant="danger" testID={"application-decline-" + applicant.id}
      onPress={() => void openDeclineApplication(dlg, applicant, decided)} />
    <Button size={size} label="Accept" variant="primary" testID={"application-accept-" + applicant.id}
      disabled={checking || applicant.has_account} onPress={() => void accept()} />
    {stepUp.prompt}
  </>;
}

/** An application whose email already signs in (#1612): marked, with why it can only be declined. */
function HasAccount({ row }: { row: Application }) {
  const { c } = useAdminUi();
  if (!row.has_account || row.status === "declined") return null;
  return <View style={{ gap: 6, flexBasis: "100%", alignItems: "flex-start" }} testID={"application-has-account-" + row.id}>
    <Badge label="Already has an account" tone="warn" />
    <Text style={{ color: c.textSecondary, fontSize: 13 }}>
      Someone already signs in with this email, so it can&apos;t be accepted. Change that person&apos;s details or permissions under Find a person, and decline this one.
    </Text>
  </View>;
}

/** A declined application (#1612): when and why, and the way back. Declining erases nothing the applicant sent. */
function Declined({ dlg, row, reopened }: { dlg: Dialog; row: Application; reopened: () => void }) {
  const { c } = useAdminUi();
  const [busy, setBusy] = useState(false);
  const reopen = async () => {
    const asked = authGeneration();
    if (!(await dlg.confirm({ title: "Reopen " + row.dealership + "?", confirmLabel: "Reopen", message:
      "It goes back with the new applications, with everything they sent. They may have had an email saying it wasn't approved, and reopening sends them nothing. "
      + "A question they had not answered must be asked again. It is still deleted 180 days after they applied." }))) return;
    if (asked !== authGeneration()) return;
    setBusy(true);
    try {
      await apiFetch(`/api/admin/onboarding/${encodeURIComponent(row.id)}/reopen`, { method: "POST", generation: asked });
      if (asked !== authGeneration()) return;
      toast.success("Application reopened", row.dealership + " is with the new applications again.");
      reopened();
    } catch (e: any) {
      if (asked === authGeneration()) toast.error("Couldn't reopen the application", e?.message || "Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <Button size="small" label="Reopen" testID={"application-reopen-" + row.id} loading={busy} onPress={() => void reopen()} />
    <Text style={{ color: c.textSecondary, fontSize: 13, flexBasis: "100%" }}>
      {"Declined" + (row.decided_at ? " " + adminTime(row.decided_at) : "") + (row.decline_reason ? ": " + row.decline_reason : "")}
    </Text>
  </>;
}

type Exchange = { id: string; asked_at: string; message: string; replied_at?: string | null; reply?: string | null; documents: number };
type Detail = { application: Record<string, unknown>; documents?: FiledDocument[]; status?: string; reference?: string;
  history?: Exchange[]; email_confirmed?: boolean };

/** The application's state as a badge: waiting for the applicant, answered (back with the admins) or new. */
export function statusBadge(status: string, answered?: boolean): { label: string; tone: "warn" | "info" } {
  if (status === "needs_info") return { label: "Needs information", tone: "warn" };
  if (status === "declined") return { label: "Declined", tone: "warn" };
  if (answered) return { label: "Answered", tone: "info" };
  return { label: status === "new" ? "New" : capital(status.replace(/_/g, " ")), tone: "warn" };
}

/** Every question asked and every answer given, oldest first, as they were written (#724). */
function History({ items }: { items: Exchange[] }) {
  const { c } = useAdminUi();
  const muted = { color: c.textSecondary, fontSize: 13 };
  if (!items.length) return null;
  return <View style={{ gap: 10, paddingVertical: 12 }} testID="application-history">
    <Text style={{ color: c.text, fontWeight: "600", fontSize: 15 }}>Questions and answers</Text>
    {items.map((item, i) => <View key={item.id} style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: 10, gap: 6 }}>
      <Text style={muted}>{"Asked " + adminTime(item.asked_at)}</Text>
      <Text selectable style={{ color: c.text, fontSize: 15 }}>{item.message}</Text>
      {item.replied_at ? <>
        <Text style={muted}>{"Answered " + adminTime(item.replied_at)
          + (item.documents ? ` · ${item.documents} ${item.documents === 1 ? "document" : "documents"} added` : "")}</Text>
        <Text selectable style={{ color: c.text, fontSize: 15 }}>{item.reply}</Text>
      </> : <Text style={muted}>{i < items.length - 1 ? "Not answered: a later question replaced it" : "No answer yet"}</Text>}
    </View>)}
  </View>;
}

/** One full application, read when the admin opens it (the server records the read). */
function ApplicationDetail({ dlg, row, back, decided, changed }:
  { dlg: Dialog; row: Application; back: () => void; decided: () => void; changed: () => void }) {
  const { c } = useAdminUi();
  const [revision, setRevision] = useState(0);
  const { data, error } = useRead<Detail>("/api/admin/onboarding/" + encodeURIComponent(row.id), revision);
  const muted = { color: c.textSecondary, fontSize: 13 };
  const entries = Object.entries(data?.application || {}).filter(([key]) => key !== "id");
  const badge = statusBadge(data?.status || row.status, (data?.history || []).some((h) => h.replied_at) && data?.status !== "needs_info");
  const asked = () => { setRevision((n) => n + 1); changed(); };
  return <View testID="accounts-application-detail">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to applications" variant="ghost" onPress={back} /></View>
    <PageHeader title={data ? String(data.application.dealership || "Dealer application") : row.dealership || "Dealer application"}
      description="Check the dealership's details, then accept it to create the dealership and their dealer account from them, decline it, or ask the applicant for more information."
      actions={data ? <>
        <Button label="Ask for information" testID={"application-ask-" + row.id} onPress={() => void openRequestInfo(dlg, row, asked)} />
        <Decide dlg={dlg} applicant={row} decided={decided} />
      </> : null} />
    {data && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "center", paddingBottom: 8 }}>
      <Badge label={badge.label} tone={badge.tone} testID="application-status" />
      {data.reference ? <Text selectable style={muted}>{"Reference " + data.reference}</Text> : null}
      <Text style={muted}>{data.email_confirmed ? "Email address confirmed by the applicant" : "Email address not confirmed"}</Text>
    </View>}
    <HasAccount row={row} />
    {data && <History items={data.history || []} />}
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, paddingVertical: 12 }}>{error}</Text> :
      !data ? <Text style={[muted, { paddingVertical: 12 }]}>Loading…</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 32 }}>
      {entries.map(([key, value]) => <View key={key} style={{ flexGrow: 1, flexBasis: 280, gap: 4, borderTopWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
        <Text style={muted}>{LABELS[key as keyof typeof LABELS] || capital(key.replace(/_/g, " "))}</Text>
        <Text selectable style={{ color: c.text, fontSize: 15 }}>{key.endsWith("_at") && typeof value === "string" ? adminTime(value) : shown(value)}</Text>
      </View>)}
    </View>
    {data && <DocumentList title="Supporting documents" documents={data.documents || []}
      path={(id) => `/api/admin/onboarding/${encodeURIComponent(row.id)}/documents/${id}`}
      empty="No documents were uploaded with this application." />}
  </View>;
}


/** The Applications tab of Accounts (owner, 17 Dec 2026, #1290): the list, or one application opened from it. */
export function Applications() {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [after, setAfter] = useState<(string | null)[]>([null]);
  const [open, setOpen] = useState<Application>();
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<"" | "new" | "needs_info" | "declined">("");
  const dlg = useDialog();
  const q = useSearch(term);
  const cursor = after[after.length - 1];
  const { data, error } = useRead<{ applications: Application[]; next_after: string | null }>(
    "/api/admin/dealer-directory/applications?limit=50&q=" + q + (status ? "&status=" + status : "")
      + (cursor ? "&after=" + encodeURIComponent(cursor) : ""), revision);
  const muted = { color: c.textSecondary, fontSize: 13 };
  // A decided application leaves the list: read the page again (and leave an open one).
  const decided = () => { setOpen(undefined); setRevision((n) => n + 1); };
  if (open) return <ApplicationDetail dlg={dlg} row={open} back={() => setOpen(undefined)} decided={decided}
    changed={() => setRevision((n) => n + 1)} />;
  return <View testID="accounts-applications" style={{ gap: 12 }}>
    <Text style={{ color: c.textSecondary }}>People who asked for access. Accept one to create its dealership and their dealer account, or decline it. Only a full application can be asked for more information: open it with Review application.</Text>
    <Tabs label="Application status" value={status} onChange={(v) => { setStatus(v); setAfter([null]); }} options={[
      { value: "", label: "All open", testID: "applications-all" },
      { value: "new", label: "New and answered", testID: "applications-new" },
      { value: "needs_info", label: "Needs information", testID: "applications-needs-info" },
      { value: "declined", label: "Declined", testID: "applications-declined" }]} />
    <SearchBox hint="Search applications or a reference (AP-…)" value={term} set={(v) => { setTerm(v); setAfter([null]); }} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, paddingVertical: 12 }}>{error}</Text> :
      !data ? <Text style={[muted, { paddingVertical: 12 }]}>Loading…</Text> :
      !data.applications.length ? <Text style={[muted, { paddingVertical: 12 }]}>{status === "declined" ? "No declined applications" : "No pending applications"}</Text> : null}
    {data?.applications.map((a) => <View key={a.id} style={{ borderTopWidth: 1, borderColor: c.border, paddingVertical: 14, flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
      <View style={{ flexGrow: 1, flexBasis: 240, gap: 4 }}>
        <Text style={{ color: c.text, fontWeight: "600", fontSize: 15 }}>{a.dealership}</Text>
        <Text style={muted}>{a.first_name} {a.surname} · {a.province}</Text>
      </View>
      <View style={{ flexGrow: 1, flexBasis: 240, gap: 4 }}>
        <Text selectable style={{ color: c.text }}>{a.email}</Text>
        <Text selectable style={muted}>{a.mobile}</Text>
      </View>
      <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
        <Text style={muted}>{["AP-" + a.id.slice(0, 8).toUpperCase(), adminTime(a.created_at), a.role, a.referral_code && "Referral " + a.referral_code].filter(Boolean).join(" · ")}</Text>
      </View>
      {a.full_application ? <Badge label="Full application" tone="info" testID={"application-full-" + a.id} /> : null}
      <Badge label={statusBadge(a.status, a.answered).label} tone={statusBadge(a.status, a.answered).tone}
        testID={"application-status-" + a.id} />
      {/* A full application is reviewed first; a short request has nothing more to read, so it is decided here. */}
      {a.status === "declined" ? <Declined dlg={dlg} row={a} reopened={decided} />
        : a.full_application ? <Button size="small" label="Review application" testID={"application-review-" + a.id} onPress={() => setOpen(a)} />
        : <Decide dlg={dlg} applicant={a} decided={decided} size="small" />}
      <HasAccount row={a} />
    </View>)}
    <View style={{ flexDirection: "row", gap: 10, paddingTop: 12 }}>
      {after.length > 1 && <Button label="Previous" onPress={() => setAfter(after.slice(0, -1))} />}
      {data?.next_after ? <Button label="Next" onPress={() => setAfter([...after, data.next_after])} /> : null}
    </View>
  </View>;
}
