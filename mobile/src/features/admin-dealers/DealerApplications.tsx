import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { Button } from "@/src/features/admin-shell/ui";
import { useTheme } from "@/src/theme/ThemeContext";
import { LABELS } from "@/src/redesign/onboarding/model";

type Application = { id: string; dealership: string; first_name: string; surname: string; province: string; created_at: string };

export function DealerApplications() {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Application[]>([]);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true); setError(""); setDetail(null);
    try { const data = await apiFetch("/api/admin/onboarding"); setRows(data.applications); setOpen(true); }
    catch { setError("Could not load dealer applications. Try again."); }
    finally { setBusy(false); }
  }
  async function view(id: string) {
    setBusy(true); setError(""); setDetail(null);
    try { const data = await apiFetch("/api/admin/onboarding/" + encodeURIComponent(id)); setDetail(data.application); }
    catch { setError("Could not open this application."); }
    finally { setBusy(false); }
  }
  return <View style={{ gap: 10, paddingVertical: 12 }}>
    <Button label={open ? "Close dealer applications" : "Dealer applications"} disabled={busy}
      onPress={() => { if (open) { setOpen(false); setDetail(null); setRows([]); setError(""); } else void load(); }} />
    {error && <Text accessibilityRole="alert" style={{ color: colors.text }}>{error}</Text>}
    {open && <ScrollView style={{ maxHeight: 400 }} contentContainerStyle={{ gap: 12, paddingBottom: 12 }} nestedScrollEnabled>
      <Text style={{ color: colors.text, fontWeight: "600" }}>Applications awaiting verification</Text>
      <Text style={{ color: colors.text }}>Review the application and verify the dealership. Create the dealership and its user using the existing admin process. No account has been created automatically.</Text>
      <Button label="Refresh applications" disabled={busy} onPress={load} />
      {rows.length === 0 && !busy && <Text style={{ color: colors.text }}>No applications found.</Text>}
      {rows.map((row) => <View key={row.id} style={{ gap: 4, paddingVertical: 6 }}>
        <Text style={{ color: colors.text }}>{row.dealership} · {row.first_name} {row.surname} · {row.province}</Text>
        <Button label="Review application" disabled={busy} onPress={() => view(row.id)} />
      </View>)}
      {detail && <View style={{ gap: 8, paddingVertical: 12 }}>
        <Text style={{ color: colors.text, fontWeight: "700" }}>Application details</Text>
        {Object.entries(detail).map(([key, value]) => <View key={key} style={{ gap: 3 }}>
          <Text style={{ color: colors.text, fontWeight: "600" }}>{LABELS[key as keyof typeof LABELS] || key.replace(/_/g, " ")}</Text>
          <Text selectable style={{ color: colors.text }}>{Array.isArray(value) ? value.join("; ") || "None" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value || "Not supplied")}</Text>
        </View>)}
        <Button label="Close details" onPress={() => setDetail(null)} />
      </View>}
    </ScrollView>}
  </View>;
}
