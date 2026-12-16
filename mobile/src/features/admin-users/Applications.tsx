/** Cockpit > Accounts (#1081): pending access requests, a page at a time. Moved here from the old Dealers screen.
 * A full dealer application (#968) is marked and opens its details here, read from the admin onboarding route.
 * Each one is accepted (its dealership and dealer account made from it) or declined with a reason (#724). */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { useDialog, type Dialog } from "@/src/components/feedback/dialog";
import { sastLocaleString } from "@/src/utils/sast";
import { LABELS } from "@/src/redesign/onboarding/model";
import { AdminPage, Badge, Button, PageHeader, useAdminUi } from "../admin-shell/ui";
import { useRead, useSearch } from "./access";
import { openAcceptApplication, openDeclineApplication, type Applicant } from "./ApplicationDecision";
import { SearchBox } from "./SearchBox";
import { DocumentList, type FiledDocument } from "./VerificationDocuments";

type Application = Applicant & {
  mobile: string; province: string; status: string; created_at: string; referral_code?: string; full_application?: boolean;
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function shown(value: unknown) {
  if (Array.isArray(value)) return value.join("; ") || "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value === null || value === undefined || value === "" ? "Not supplied" : String(value);
}

/** Accept and Decline, for a row or an open application. The dialogs belong to the Applications page, which stays
 * mounted while a row leaves the list or the open application closes, so the one-time password stays on screen. */
function Decide({ dlg, applicant, decided, size }: { dlg: Dialog; applicant: Applicant; decided: () => void; size?: "small" }) {
  return <>
    <Button size={size} label="Decline" variant="danger" testID={"application-decline-" + applicant.id}
      onPress={() => void openDeclineApplication(dlg, applicant, decided)} />
    <Button size={size} label="Accept" variant="primary" testID={"application-accept-" + applicant.id}
      onPress={() => void openAcceptApplication(dlg, applicant, decided)} />
  </>;
}

/** One full application, read when the admin opens it (the server records the read). */
function ApplicationDetail({ dlg, row, back, decided }: { dlg: Dialog; row: Application; back: () => void; decided: () => void }) {
  const { c } = useAdminUi();
  const { data, error } = useRead<{ application: Record<string, unknown>; documents?: FiledDocument[] }>("/api/admin/onboarding/" + encodeURIComponent(row.id));
  const muted = { color: c.textSecondary, fontSize: 13 };
  const entries = Object.entries(data?.application || {}).filter(([key]) => key !== "id");
  return <AdminPage scroll testID="accounts-application-detail">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to applications" variant="ghost" onPress={back} /></View>
    <PageHeader title={data ? String(data.application.dealership || "Dealer application") : row.dealership || "Dealer application"}
      description="Check the dealership's details, then accept it to create the dealership and their dealer account from them, or decline it."
      actions={data ? <Decide dlg={dlg} applicant={row} decided={decided} /> : null} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, paddingVertical: 12 }}>{error}</Text> :
      !data ? <Text style={[muted, { paddingVertical: 12 }]}>Loading…</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 32 }}>
      {entries.map(([key, value]) => <View key={key} style={{ flexGrow: 1, flexBasis: 280, gap: 4, borderTopWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
        <Text style={muted}>{LABELS[key as keyof typeof LABELS] || capital(key.replace(/_/g, " "))}</Text>
        <Text selectable style={{ color: c.text, fontSize: 15 }}>{key.endsWith("_at") && typeof value === "string" ? sastLocaleString(value, "en-ZA") : shown(value)}</Text>
      </View>)}
    </View>
    {data && <DocumentList title="Supporting documents" documents={data.documents || []}
      path={(id) => `/api/admin/onboarding/${encodeURIComponent(row.id)}/documents/${id}`}
      empty="No documents were uploaded with this application." />}
  </AdminPage>;
}


export function Applications({ back }: { back: () => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [after, setAfter] = useState<(string | null)[]>([null]);
  const [open, setOpen] = useState<Application>();
  const [revision, setRevision] = useState(0);
  const dlg = useDialog();
  const q = useSearch(term);
  const cursor = after[after.length - 1];
  const { data, error } = useRead<{ applications: Application[]; next_after: string | null }>(
    "/api/admin/dealer-directory/applications?limit=50&q=" + q + (cursor ? "&after=" + encodeURIComponent(cursor) : ""), revision);
  const muted = { color: c.textSecondary, fontSize: 13 };
  // A decided application leaves the list: read the page again (and leave an open one).
  const decided = () => { setOpen(undefined); setRevision((n) => n + 1); };
  if (open) return <ApplicationDetail dlg={dlg} row={open} back={() => setOpen(undefined)} decided={decided} />;
  return <AdminPage scroll testID="accounts-applications">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to accounts" variant="ghost" onPress={back} /></View>
    <PageHeader title="Applications" description="People who asked for access. Accept one to create its dealership and their dealer account, or decline it." />
    <SearchBox hint="Search applications" value={term} set={(v) => { setTerm(v); setAfter([null]); }} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, paddingVertical: 12 }}>{error}</Text> :
      !data ? <Text style={[muted, { paddingVertical: 12 }]}>Loading…</Text> :
      !data.applications.length ? <Text style={[muted, { paddingVertical: 12 }]}>No pending applications</Text> : null}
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
        <Text style={muted}>{[a.created_at && sastLocaleString(a.created_at, "en-ZA"), a.role, a.referral_code && "Referral " + a.referral_code].filter(Boolean).join(" · ")}</Text>
      </View>
      {a.full_application ? <Badge label="Full application" tone="info" testID={"application-full-" + a.id} /> : null}
      <Badge label={a.status === "new" ? "New" : a.status} tone="warn" />
      {/* A full application is reviewed first; a short request has nothing more to read, so it is decided here. */}
      {a.full_application ? <Button size="small" label="Review application" testID={"application-review-" + a.id} onPress={() => setOpen(a)} />
        : <Decide dlg={dlg} applicant={a} decided={decided} size="small" />}
    </View>)}
    <View style={{ flexDirection: "row", gap: 10, paddingTop: 12 }}>
      {after.length > 1 && <Button label="Previous" onPress={() => setAfter(after.slice(0, -1))} />}
      {data?.next_after ? <Button label="Next" onPress={() => setAfter([...after, data.next_after])} /> : null}
    </View>
  </AdminPage>;
}
