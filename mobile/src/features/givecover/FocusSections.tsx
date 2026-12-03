/**
 * 1g's focus panel, left column: Identity, Mileage indicator, Condition & service, Recalls & known issues,
 * Reconditioning estimate and VIN-linked reports, each a bordered card with an outline icon and title. Only fields a
 * cover dealer may see (core/cover_view.py): the registration and licence-disc expiry are the owner's, so not shown.
 */
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "@/src/components/HapticButtons";
import { fonts, useThemeColors } from "@/src/theme";
import { formatKm, formatZAR } from "@/src/utils/format";
import { useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { MILEAGE_BANDS, mileageBand } from "@/src/features/givecover/giveModel";

function Section({ icon, title, right, children }: { icon: keyof typeof Ionicons.glyphMap; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={[s.card, { padding: 16, gap: 12 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Ionicons name={icon} size={18} color={c.text} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: "700", color: c.text }}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

function Pair({ k, v, mono }: { k: string; v?: string | number | null; mono?: boolean }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={{ width: "50%", paddingRight: 8, paddingBottom: 8 }}>
      <Text style={[s.eyebrow, { fontSize: 10 }]}>{k}</Text>
      <Text style={{ fontSize: 14, color: c.text, fontFamily: mono ? fonts.mono : undefined }}>{v || "—"}</Text>
    </View>
  );
}

export function FocusSections({ sub }: { sub: any }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const [recallsOpen, setRecallsOpen] = useState(false);
  const band = mileageBand(sub.mileage, sub.year_of_production ?? sub.year);
  const ins = sub.vehicle_insights;
  const recon: any[] = sub.reconditioning_items || [];
  const reconTotal = sub.reconditioning_total_zar ?? recon.reduce((a, r) => a + (r.amount_zar || 0), 0);
  const steps = sub.condition ? Math.min(4, Math.ceil(sub.condition / 2.5)) : 0;
  const reports = Object.entries(sub.reports || {}) as [string, any][];
  const REPORT_NAME: Record<string, string> = { kredo_vin_history: "Accident & claim history", kredo_cartrust: "CarTrust ownership" };

  return (
    <View style={{ gap: 14 }}>
      <Section icon="id-card-outline" title="Identity">
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          <Pair k="VIN" v={sub.vin} mono />
          <Pair k="Engine no" v={sub.engine_number} mono />
          <Pair k="M&M code" v={sub.mm_code || sub.tu_values_mm_code} mono />
          <Pair k="Registered" v={sub.year_registered} />
          <Pair k="Colour" v={sub.colour} />
          <Pair k="Gearbox · fuel" v={[sub.transmission, sub.fuel_type].filter(Boolean).join(" · ")} />
        </View>
      </Section>

      {band ? (
        <Section icon="speedometer-outline" title="Mileage indicator"
          right={<View style={[styles.badge, { backgroundColor: band.band.colour }]}><Text style={styles.badgeText}>{band.band.label}</Text></View>}>
          <Text style={[s.money, { fontSize: 28 }]}>{formatKm(sub.mileage)}</Text>
          <Text style={[s.muted, { fontSize: 13, marginTop: -8 }]}>{`on a ${sub.year_of_production ?? sub.year} model · ${formatKm(band.perYear)}/yr`}</Text>
          <View>
            <View style={{ flexDirection: "row", gap: 2, height: 8 }}>
              {MILEAGE_BANDS.map((b, i) => (
                <View key={b.label} style={{ flex: 1, backgroundColor: b.colour, opacity: i === band.index ? 1 : 0.28, borderRadius: 2 }} />
              ))}
            </View>
            <View style={[styles.marker, { left: `${band.position * 100}%`, borderColor: c.text, backgroundColor: c.bg }]} />
          </View>
          <View style={{ flexDirection: "row" }}>
            {MILEAGE_BANDS.map((b, i) => (
              <Text key={b.label} style={{ flex: 1, fontSize: 11, textAlign: "center", color: i === band.index ? b.colour : c.textSecondary, fontWeight: i === band.index ? "800" : "500" }}>{b.label}</Text>
            ))}
          </View>
          <Text style={[s.muted, { fontSize: 12 }]}>{band.typical}</Text>
        </Section>
      ) : null}

      <Section icon="construct-outline" title="Condition & service">
        <View style={[styles.overall, { borderColor: c.text }]}>
          <View style={{ flex: 1 }}>
            <Text style={[s.eyebrow, { fontSize: 10 }]}>Overall condition</Text>
            <Text style={{ fontSize: 18, fontWeight: "800", color: c.text }}>{sub.condition ? `${sub.condition}/10` : "—"}</Text>
          </View>
          <View style={{ flexDirection: "row", gap: 4 }}>
            {[1, 2, 3, 4].map((i) => <View key={i} style={{ width: 22, height: 6, borderRadius: 2, backgroundColor: i <= steps ? c.lime : c.border }} />)}
          </View>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          <Pair k="Cosmetic" v={sub.cosmetic_condition ? `${sub.cosmetic_condition}/10` : null} />
          <Pair k="Interior" v={sub.interior_condition ? `${sub.interior_condition}/10` : null} />
          <Pair k="Mechanical" v={sub.mechanical_condition ? `${sub.mechanical_condition}/10` : null} />
          <Pair k="General" v={sub.history_condition ? `${sub.history_condition}/10` : null} />
          <Pair k="Service history" v={sub.service_history} />
          <Pair k="Last service" v={[sub.last_service_date ? String(sub.last_service_date).slice(0, 10) : null, sub.last_service_mileage ? formatKm(sub.last_service_mileage) : null].filter(Boolean).join(" · ")} />
          <Pair k="Warranty · plans" v={[sub.factory_warranty_status && `Warranty ${sub.factory_warranty_status}`, sub.maintenance_plan_status && `Maintenance ${sub.maintenance_plan_status}`, sub.service_plan_status && `Service plan ${sub.service_plan_status}`].filter(Boolean).join(" · ")} />
        </View>
      </Section>

      <Section icon="alert-circle-outline" title="Recalls & known issues"
        right={<Pressable onPress={() => setRecallsOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: recallsOpen }} hitSlop={8}>
          <Ionicons name={recallsOpen ? "chevron-up" : "chevron-down"} size={18} color={c.textSecondary} /></Pressable>}>
        {!recallsOpen ? null : !ins ? (
          <Text style={[s.muted, { fontSize: 13 }]}>{"Not checked yet. The car's own dealership runs this check."}</Text>
        ) : (
          <View style={{ gap: 10 }}>
            {([["Published recalls", ins.recalls], ["Common failure modes", ins.common_issues]] as const).map(([h, list]) => (
              <View key={h} style={{ gap: 4 }}>
                <Text style={s.eyebrow}>{h}</Text>
                {(list || []).length ? (list || []).map((r: any, i: number) => (
                  <Text key={i} style={{ fontSize: 13, color: c.text }}>{`• ${r.title}${r.summary ? ` — ${r.summary}` : ""}`}</Text>
                )) : <Text style={[s.muted, { fontSize: 13 }]}>None listed.</Text>}
              </View>
            ))}
            <Text style={s.eyebrow}>Pre-purchase checklist</Text>
            {(ins.buying_checklist || []).map((t: string, i: number) => <Text key={i} style={{ fontSize: 13, color: c.text }}>{`• ${t}`}</Text>)}
          </View>
        )}
      </Section>

      <Section icon="hammer-outline" title="Reconditioning estimate" right={<Text style={[s.money, { fontSize: 16 }]}>{formatZAR(reconTotal)}</Text>}>
        {recon.length ? recon.map((r, i) => (
          <View key={i} style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 14, color: c.text }}>{r.category || r.label}</Text>
            <Text style={[s.money, { fontSize: 14 }]}>{formatZAR(r.amount_zar)}</Text>
          </View>
        )) : <Text style={[s.muted, { fontSize: 13 }]}>No reconditioning listed.</Text>}
      </Section>

      <Section icon="document-text-outline" title="VIN-linked reports">
        {reports.length ? reports.map(([k, r]) => (
          <View key={k} style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 14, color: c.text }}>{REPORT_NAME[k] || k.replace(/_/g, " ")}</Text>
            <Text style={[s.muted, { fontSize: 13 }]}>{r?.status || "—"}</Text>
          </View>
        )) : <Text style={[s.muted, { fontSize: 13 }]}>No reports ordered on this car yet.</Text>}
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: "800", color: "#0A0A0A", textTransform: "uppercase", letterSpacing: 0.6 },
  marker: { position: "absolute", top: -4, width: 16, height: 16, marginLeft: -8, borderRadius: 8, borderWidth: 2 },
  overall: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderWidth: 1, borderRadius: 10 },
});
