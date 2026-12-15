/** Cockpit > Accounts (#1081): pending access requests, a page at a time. Moved here from the old Dealers screen. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { sastLocaleString } from "@/src/utils/sast";
import { AdminPage, Badge, Button, PageHeader, useAdminUi } from "../admin-shell/ui";
import { useRead, useSearch } from "./access";
import { SearchBox } from "./SearchBox";

type Application = {
  id: string; dealership: string; first_name: string; surname: string; email: string; mobile: string; province: string;
  status: string; created_at: string; role?: string; referral_code?: string;
};

export function Applications({ back }: { back: () => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [after, setAfter] = useState<(string | null)[]>([null]);
  const q = useSearch(term);
  const cursor = after[after.length - 1];
  const { data, error } = useRead<{ applications: Application[]; next_after: string | null }>(
    "/api/admin/dealer-directory/applications?limit=50&q=" + q + (cursor ? "&after=" + encodeURIComponent(cursor) : ""));
  const muted = { color: c.textSecondary, fontSize: 13 };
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
      <Badge label={a.status === "new" ? "New" : a.status} tone="warn" />
    </View>)}
    <View style={{ flexDirection: "row", gap: 10, paddingTop: 12 }}>
      {after.length > 1 && <Button label="Previous" onPress={() => setAfter(after.slice(0, -1))} />}
      {data?.next_after ? <Button label="Next" onPress={() => setAfter([...after, data.next_after])} /> : null}
    </View>
  </AdminPage>;
}
