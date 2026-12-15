/** Cockpit > Accounts (#1081): pending access requests, a page at a time. Moved here from the old Dealers screen.
 * A full dealer application (#968) is marked and opens its details here, read from the admin onboarding route. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { sastLocaleString } from "@/src/utils/sast";
import { LABELS } from "@/src/redesign/onboarding/model";
import { AdminPage, Badge, Button, PageHeader, useAdminUi } from "../admin-shell/ui";
import { useRead, useSearch } from "./access";
import { SearchBox } from "./SearchBox";

type Application = {
  id: string; dealership: string; first_name: string; surname: string; email: string; mobile: string; province: string;
  status: string; created_at: string; role?: string; referral_code?: string; full_application?: boolean;
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function shown(value: unknown) {
  if (Array.isArray(value)) return value.join("; ") || "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value === null || value === undefined || value === "" ? "Not supplied" : String(value);
}

/** One full application, read when the admin opens it (the server records the read). */
function ApplicationDetail({ id, back }: { id: string; back: () => void }) {
  const { c } = useAdminUi();
  const { data, error } = useRead<{ application: Record<string, unknown> }>("/api/admin/onboarding/" + encodeURIComponent(id));
  const muted = { color: c.textSecondary, fontSize: 13 };
  const entries = Object.entries(data?.application || {}).filter(([key]) => key !== "id");
  return <AdminPage scroll testID="accounts-application-detail">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to applications" variant="ghost" onPress={back} /></View>
    <PageHeader title={data ? String(data.application.dealership || "Dealer application") : "Dealer application"}
      description="Verify the dealership before creating it. Nothing has been created automatically: create the dealership and its people from the dealer network." />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, paddingVertical: 12 }}>{error}</Text> :
      !data ? <Text style={[muted, { paddingVertical: 12 }]}>Loading…</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 32 }}>
      {entries.map(([key, value]) => <View key={key} style={{ flexGrow: 1, flexBasis: 280, gap: 4, borderTopWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
        <Text style={muted}>{LABELS[key as keyof typeof LABELS] || capital(key.replace(/_/g, " "))}</Text>
        <Text selectable style={{ color: c.text, fontSize: 15 }}>{key.endsWith("_at") && typeof value === "string" ? sastLocaleString(value, "en-ZA") : shown(value)}</Text>
      </View>)}
    </View>
  </AdminPage>;
}


export function Applications({ back }: { back: () => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [after, setAfter] = useState<(string | null)[]>([null]);
  const [open, setOpen] = useState<string>();
  const q = useSearch(term);
  const cursor = after[after.length - 1];
  const { data, error } = useRead<{ applications: Application[]; next_after: string | null }>(
    "/api/admin/dealer-directory/applications?limit=50&q=" + q + (cursor ? "&after=" + encodeURIComponent(cursor) : ""));
  const muted = { color: c.textSecondary, fontSize: 13 };
  if (open) return <ApplicationDetail id={open} back={() => setOpen(undefined)} />;
  return <AdminPage scroll testID="accounts-applications">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to accounts" variant="ghost" onPress={back} /></View>
    <PageHeader title="Applications" description="People who asked for access. Create their dealership and add them from the dealer network." />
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
      {a.full_application ? <Button size="small" label="Review application" testID={"application-review-" + a.id} onPress={() => setOpen(a.id)} /> : null}
    </View>)}
    <View style={{ flexDirection: "row", gap: 10, paddingTop: 12 }}>
      {after.length > 1 && <Button label="Previous" onPress={() => setAfter(after.slice(0, -1))} />}
      {data?.next_after ? <Button label="Next" onPress={() => setAfter([...after, data.next_after])} /> : null}
    </View>
  </AdminPage>;
}
