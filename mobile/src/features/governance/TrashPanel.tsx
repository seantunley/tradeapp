/** The trash: deleted records wait here and can be put back, or deleted permanently with a reason. */
import React, { useState } from "react";
import { Alert, Text, TextInput, View } from "react-native";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Trash2 from "lucide-react-native/icons/trash-2";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { usePaged, when } from "./data";
import { Field, Json, Problem } from "./parts";

export function TrashPanel() {
  const { c } = useAdminUi();
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const list = usePaged<any>("/api/admin/trash", { q });
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const stepUp = useStepUp();

  const restore = async (id: string) => {
    setBusy(true);
    try {
      const done = await apiFetch(`/api/admin/trash/${id}/restore`, { method: "POST" });
      list.setItems((prev) => prev.filter((i) => i.id !== id));
      // A restored dealer group can change who is billed: the server says how.
      toast.success("Restored", ["The record is back where it was.", ...(done?.restored?.billing ?? [])].join(" "));
    } catch (e: any) {
      toast.error("Couldn't restore the record", e);
    } finally {
      setBusy(false);
    }
  };
  const purge = (id: string) => {
    if (reason.trim().length < 5) {
      toast.warning("Reason required", "Say why this is being deleted permanently (at least 5 characters).");
      return;
    }
    Alert.alert("Delete permanently?", "This cannot be undone. The audit trail keeps a record of what it was.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete permanently", style: "destructive", onPress: async () => {
        setBusy(true);
        try {
          const gone = await stepUp.send(authGeneration(), (generation) => apiFetch(`/api/admin/trash/${id}/purge`,
            { method: "POST", generation, body: JSON.stringify({ reason: reason.trim() }) }));
          if (!gone) return; // the sign-in check was cancelled: the record is still in the trash
          list.setItems((prev) => prev.filter((i) => i.id !== id));
          setReason("");
        } catch (e: any) {
          toast.error("Couldn't delete the record permanently", e);
        } finally {
          setBusy(false);
        }
      } },
    ]);
  };

  return (
    <View testID="trash-panel">
      <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-end", marginBottom: 16, flexWrap: "wrap" }}>
        <Field label="Search" placeholder="label, reason, record id" value={draft} onChange={setDraft} onSubmit={() => setQ(draft)} testID="trash-q" />
        <Button label="Search" variant="primary" onPress={() => setQ(draft)} testID="trash-search" />
        <Button icon={RefreshCw} accessibilityLabel="Refresh" onPress={list.reload} testID="trash-refresh" />
      </View>
      <Problem text={list.error} />
      {!list.items.length && !list.loading && !list.error ? <Card><EmptyState icon={Trash2} title="The trash is empty" /></Card> : null}
      <View style={{ gap: 8 }}>
        {list.items.map((item) => {
          const expanded = open === item.id;
          return (
            <Card key={item.id} testID={`trash-row-${item.id}`}>
              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <Badge label={item.collection} />
                <View style={{ flex: 1, minWidth: 240 }}>
                  <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{item.label}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 12, marginTop: 4 }}>{when(item.deleted_at)} · {item.deleted_by?.name || "system"} · {item.reason}</Text>
                </View>
                <Button size="small" variant="ghost" label={expanded ? "Hide" : "Details"} onPress={() => { setOpen(expanded ? null : item.id); setReason(""); }} testID={`trash-toggle-${item.id}`} />
              </View>
              {expanded ? (
                <View style={{ gap: 10, marginTop: 12 }}>
                  <Json value={item.counts} />
                  <View style={{ flexDirection: "row" }}>
                    <Button variant="primary" label="Restore" onPress={() => restore(item.id)} disabled={busy} testID={`trash-restore-${item.id}`} />
                  </View>
                  <TextInput accessibilityLabel="Reason for permanent deletion" placeholder="Reason for permanent deletion" placeholderTextColor={c.textDisabled}
                    value={reason} onChangeText={setReason} testID={`trash-reason-${item.id}`}
                    style={{ minHeight: 36, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg, color: c.text, fontSize: 13 }} />
                  <View style={{ flexDirection: "row" }}>
                    <Button variant="danger" label="Delete permanently" onPress={() => purge(item.id)} disabled={busy} testID={`trash-purge-${item.id}`} />
                  </View>
                </View>
              ) : null}
            </Card>
          );
        })}
      </View>
      {list.next ? <View style={{ alignItems: "center", marginTop: 16 }}><Button label="Load more" onPress={() => list.more()} loading={list.loading} /></View> : null}
      {stepUp.prompt}
    </View>
  );
}
