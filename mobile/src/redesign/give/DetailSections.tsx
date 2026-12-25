/**
 * Give cover car detail sections (#6c): identity, mileage indicator, condition & service, recalls, recon, reports,
 * TransUnion values and live listings. Uses the cover detail view's approved registration and vehicle facts.
 */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { extrasText, panelsText } from "@/src/features/submit/options";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { dayMonth, km, rand, randK } from "../format";
import { body, heading, mono, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { TransUnionLogo } from "../TransUnionLogo";
import { C, useTokens } from "../tokens";
import { Label, Panel, Row, Rows, Tag } from "../ui";
import { conditionLabel, serviceLabel, serviceRows } from "../vehicle/model";
import { countText, type SiteSummary } from "../vehicle/useMarket";
import { BAND_LABELS, bandOf, fuelOf, transOf, yearOf } from "./filters";
import { reconTotal } from "./view";

const COND_DESC: Record<string, string> = {
  Excellent: "Looks new. No faults.", "Very good": "Minor wear. Nothing to fix.", Good: "Scratches or dents. Small repairs.",
  Fair: "Visible damage or mechanical problems.", Poor: "Visible damage or mechanical problems.",
};
const SCALE = ["Fair", "Good", "Very good", "Excellent"];
const PLAN: Record<string, string> = { active: "Active", expired: "Expired" };

/** Public shares use the same facts in expandable rows. Signed-in car pages keep their existing layout. */
export const FoldDetails = React.createContext(false);

/** A detail section is the design system's Panel: a bordered ink block on desktop, a hairline section on the phone. */
export function Section({ title, right, children, compact, testID, defaultOpen }: {
  title: string; right?: React.ReactNode; children: React.ReactNode; compact?: boolean; testID?: string;
  /** Folded (shared page) only: start expanded. */
  defaultOpen?: boolean;
}) {
  const folded = React.useContext(FoldDetails);
  const [open, setOpen] = React.useState(!!defaultOpen);
  if (folded) return (
    <View style={{ backgroundColor: C.ink, borderRadius: 12, borderWidth: 1, borderColor: C.mist }} testID={testID}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        testID={testID ? `${testID}-toggle` : undefined}
        style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
        <NavIcon name="submissions" color={C.sand} size={17} />
        <Text style={[body(600), { fontSize: 16, color: C.white, flex: 1 }]}>{title}</Text>
        <NavIcon name={open ? "chevUp" : "down"} color={C.sand} size={18} />
      </Pressable>
      <Reveal open={open} style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        {right ? <View style={{ alignSelf: "flex-start" }}>{right}</View> : null}
        {children}
      </Reveal>
    </View>
  );
  if (compact) {
    return (
      <Panel style={s.compactPanel} testID={testID}>
        <View style={s.compactHeader}>
          <Text accessibilityRole="header" style={s.compactTitle}>{title}</Text>
          {right}
        </View>
        {children}
      </Panel>
    );
  }
  return <Panel title={title} right={right}>{children}</Panel>;
}

const muted55 = (mode: string) => (mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)");

export function Identity({ sub, columns = 3, plate = true }: { sub: any; columns?: number; plate?: boolean }) {
  const t = useTokens();
  const rows = [...(plate ? [["Registration", sub?.license_number]] : []), ["M&M code", sub?.tu_values_mm_code ?? sub?.mm_code],
    ["VIN", sub?.vin], ["Engine no", sub?.engine_number],
    ["Colour", sub?.colour], ["Gearbox · fuel", [transOf(sub), fuelOf(sub)].filter(Boolean).join(" · ")], ["Year", yearOf(sub)]];
  return (
    <Section title="Identity & licence" right={<Tag label="From licence disc" tone="neutral" />}>
      <View style={s.grid}>
        {rows.map(([k, v]) => (
          <View key={k} style={{ width: `${100 / columns}%`, paddingRight: 16, paddingBottom: 12 }}>
            <Label size={10} style={{ color: muted55(t.mode) }}>{k}</Label>
            <Text style={[mono, { fontSize: 14, letterSpacing: 0.28, color: t.text }]}>{v || "—"}</Text>
          </View>
        ))}
      </View>
    </Section>
  );
}

export function MileageIndicator({ sub }: { sub: any }) {
  const t = useTokens();
  const bi = bandOf(sub);
  const now = new Date();
  const y = yearOf(sub);
  const age = y ? Math.max(0.5, now.getFullYear() + now.getMonth() / 12 - y) : 1;
  const ex = [0, 10000, 15000, 20000, 25000, 30000].map((x) => x * age);
  const fr = Math.min(1, Math.max(0, ((sub?.mileage ?? 0) - ex[bi]) / (ex[bi + 1] - ex[bi] || 1)));
  const group = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return (
    <Section title="Mileage" right={
      <View style={[s.bandTag, { backgroundColor: t.mileage[bi] }]}><Text style={[body(600), { fontSize: 12, color: "#0A0A0A" }]}>{BAND_LABELS[bi]}</Text></View>}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
        <Text style={[heading(600), { fontSize: 40, lineHeight: 39, color: t.text, fontVariant: ["tabular-nums"] }]}>{group(sub?.mileage ?? 0)}</Text>
        <Text style={[body(400), { fontSize: 16, color: t.muted }]}>km</Text>
      </View>
      <Text style={[body(400), s.l13, { marginTop: 4, color: t.muted }]}>{`on a ${y ?? "—"} model · ${group((sub?.mileage ?? 0) / age)} km/yr`}</Text>
      <View style={{ marginTop: 12 }}>
        <View style={{ flexDirection: "row", gap: 2 }}>
          {t.mileage.map((h, i) => <View key={i} style={{ flex: 1, height: 8, backgroundColor: h, opacity: i === bi ? 1 : 0.28 }} />)}
        </View>
        <View style={[s.marker, { left: `${((bi + fr) / 5) * 100}%`, backgroundColor: t.bg, borderColor: t.text }]} />
      </View>
      <View style={{ flexDirection: "row", gap: 2, marginTop: 6 }}>
        {BAND_LABELS.map((l, i) => (
          <Text key={l} style={[i === bi ? body(600) : body(400), { flex: 1, textAlign: "center", fontSize: 12, color: i === bi ? t.mileage[i] : t.muted }]}>{l}</Text>
        ))}
      </View>
      <Text style={[body(400), s.l12, { marginTop: 8, color: t.muted }]}>{`Typical for a ${age.toFixed(1)}-year-old car: ${group(ex[2])}–${group(ex[3])} km`}</Text>
    </Section>
  );
}

/** The condition's label and answer rows; with `compact`, only the answered ones and the two always worth naming.
 *  `section` keeps only the service rows or only the condition rows. */
export function conditionRows(sub: any, compact?: boolean, section?: "condition" | "service"): string[][] {
  const plans = [sub?.factory_warranty_status, sub?.maintenance_plan_status ?? sub?.service_plan_status].map((p) => PLAN[p] ?? "—");
  const service = [
    ["Service history", serviceLabel(sub) ?? "—"],
    ...serviceRows(sub),
    ["Last service", sub?.last_service_date ? dayMonth(sub.last_service_date) : "—"],
    ["Warranty · plans", compact && plans.every(plan => plan === "—") ? "—" : plans.join(" · ")],
  ];
  const condition = [
    ["Extras fitted", extrasText(sub) || "—"],
    ["Vehicle condition", panelsText(sub) || "—"],
  ];
  const rows = section === "service" ? service : section === "condition" ? condition : [...service, ...condition];
  return compact ? rows.filter(([label, value]) => value !== "—" || label === "Service history" || label === "Warranty · plans")
    .map(([label, value]) => [label, value === "—" ? "Not supplied" : value]) : rows;
}

export function ConditionService({ sub, compact, section }: { sub: any; compact?: boolean; section?: "condition" | "service" }) {
  const t = useTokens();
  const cond = conditionLabel(sub) ?? "—";
  const idx = SCALE.indexOf(cond);
  const rates = [["Cosmetic", sub?.cosmetic_condition], ["Interior", sub?.interior_condition],
    ["Mechanical", sub?.mechanical_condition], ["General", sub?.history_condition]];
  if (sub?.unseen && section !== "service") return <SubjectToView compact={compact} title={section === "condition" ? "Condition" : "Condition & service"} />;
  if (compact) {
    const summary = conditionRows(sub, true, section);
    // The phone Recon panel already shows the overall grade in its heading.
    if (section === "condition" && !summary.length && rates.every(([, value]) => value == null)) return null;
    const title = section === "service" ? "Service & plans" : section === "condition" ? "Condition" : "Condition & service";
    return (
      <Section title={title} compact right={section || cond === "—" ? null : <Tag label={cond} tone={idx >= 2 ? "green" : "dim"} />}>
        {summary.map(([label, value]) => (
          <View key={label} style={s.summaryRow}>
            <Text style={s.summaryText}>{label}</Text>
            <Text style={[s.summaryText, s.summaryValue]}>{value}</Text>
          </View>
        ))}
        {section !== "service" && rates.some(([, value]) => value != null) ? (
          <View style={s.compactRates}>
            {rates.map(([label, value]) => value == null ? null : (
              <View key={label} style={s.compactRate}>
                <Text style={s.compactLabel}>{label}</Text>
                <View style={s.score}>
                  <Text style={s.compactValue}>{`${value}/10`}</Text>
                  {value === 10 ? <NavIcon name="check" size={17} color={C.green} /> : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}
      </Section>
    );
  }
  const details = conditionRows(sub);
  return (
    <Section title="Condition & service" defaultOpen>
      <View style={[s.overall, { borderColor: t.text }]}>
        <View style={{ flex: 1 }}>
          <Label size={10} style={{ color: muted55(t.mode) }}>Overall condition</Label>
          <Text style={[heading(600), { fontSize: 24, color: t.text }]}>{cond}</Text>
          <Text style={[body(400), s.l12, { color: t.muted }]}>{COND_DESC[cond] ?? ""}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 3 }}>
          {SCALE.map((c, i) => <View key={c} style={{ width: 22, height: 8, backgroundColor: i <= idx ? t.accent : t.divider }} />)}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {rates.map(([k, v]) => (
          <View key={k} style={[s.rate, { borderColor: t.divider }]}>
            <Label size={10} style={{ color: muted55(t.mode) }}>{k}</Label>
            <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{v != null ? `${v}/10` : "—"}</Text>
          </View>
        ))}
      </View>
      <View style={{ marginTop: 10 }}>
        {details.map(([k, v]) => (
          <View key={k} style={[s.kv, { borderBottomColor: t.divider }]}>
            <Text style={[body(400), s.l13, { color: t.muted }]}>{k}</Text>
            <Text style={[body(500), s.l13, { color: t.text, textAlign: "right", flexShrink: 1 }]}>{v}</Text>
          </View>
        ))}
      </View>
    </Section>
  );
}

/** Stored AI recalls rundown. Running it is for the owning dealer (SD-7); a cover agent sees a result if one exists. */
export function Recalls({ sub, compact }: { sub: any; compact?: boolean }) {
  const t = useTokens();
  const vi = sub?.vehicle_insights;
  const groups = vi ? [["Recalls", (vi.recalls ?? []).map((r: any) => r.title)], ["Common issues", (vi.common_issues ?? []).map((r: any) => r.title)],
    ["Before you buy", vi.buying_checklist ?? []]].filter(([, items]) => (items as string[]).length) as [string, string[]][] : [];
  return (
    <Section title="Recalls & known issues" compact={compact}>
      {groups.length ? (
        <View style={{ gap: 12 }}>
          {groups.map(([k, items]) => (
            <View key={k}>
              <Label size={10} style={{ color: muted55(t.mode), marginBottom: 4 }}>{k}</Label>
              {items.map((it) => (
                <View key={it} style={[s.bullet, { borderBottomColor: t.divider }]}>
                  <View style={[s.sq, { backgroundColor: t.accent }]} />
                  <Text style={[body(400), s.l13, { flex: 1, color: t.text }]}>{it}</Text>
                </View>
              ))}
            </View>
          ))}
          <Text style={[body(400), { fontSize: 12, color: t.muted }]}>General guidance · confirm recall status with the manufacturer by VIN</Text>
        </View>
      ) : compact ? (
        <View style={s.notice}>
          <NavIcon name="info" color={C.paper} size={18} />
          <Text style={s.summaryText}>No report available yet.</Text>
        </View>
      ) : (
        <View style={[s.idle, { borderColor: t.divider }]}>
          <Text style={[body(400), s.l13, { color: t.muted }]}>No recalls rundown on this car yet.</Text>
        </View>
      )}
    </Section>
  );
}

/** A car loaded as "Vehicle unseen": its condition and recon sections hold only this (owner, 18 Dec 2026, #1330). */
export function SubjectToView({ title, compact }: { title?: string; compact?: boolean }) {
  const note = <Text style={[s.summaryText, s.subjectToView]} testID="subject-to-view">Subject to View</Text>;
  return title ? <Section title={title} compact={compact} defaultOpen>{note}</Section> : note;  // no title: inside a section already
}

export function Recon({ sub, compact }: { sub: any; compact?: boolean }) {
  const t = useTokens();
  const items: any[] = sub?.reconditioning_items ?? [];
  const total = reconTotal(sub);
  if (sub?.unseen) return <SubjectToView compact={compact} title={compact ? "Reconditioning" : "Reconditioning estimate"} />;
  return (
    <Section title={compact ? "Reconditioning" : "Reconditioning estimate"} compact={compact}
      right={!compact ? <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{rand(total)}</Text> : undefined}>
      {compact ? <Text style={s.compactTotal}>{rand(total)}</Text> : null}
      {items.length ? items.map((r, i) => (
        <View key={i} style={[s.kv, { borderBottomColor: t.divider }]}>
          <Text style={[body(400), s.l13, { color: t.text, flexShrink: 1 }]}>{r?.category}{r?.area || (r?.label && r.label !== r.category) ? <Text style={{ color: t.muted }}>{` · ${r.area || r.label}`}</Text> : null}</Text>
          <Text style={[body(500), s.l13, { color: t.text }]}>{rand(Number(r?.amount_zar) || 0)}</Text>
        </View>
      )) : <Text style={compact ? s.summaryText : [body(400), s.l13, { color: t.muted }]}>
        {compact ? "No items listed." : "No reconditioning listed."}
      </Text>}
    </Section>
  );
}

export function Reports({ reports }: { reports: any[] }) {
  const t = useTokens();
  return (
    <Section title="Reports">
      {reports.length ? reports.map((r) => (
        <View key={r.id} style={[s.report, { borderBottomColor: t.divider }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{r.name || r.type}</Text>
            <Text style={[body(400), s.l12, { color: t.muted }]}>{r.status === "delivered" ? "Ordered by the seller" : "Ordered by the seller · pending"}</Text>
          </View>
        </View>
      )) : <Text style={[body(400), s.l13, { color: t.muted }]}>{"The seller hasn't ordered any reports."}</Text>}
    </Section>
  );
}

/** The TransUnion strip: the logo, then the M&M code, list price, trade and retail values. */
export function TuValues({ sub }: { sub: any }) {
  const v = carValues(sub); // TransUnion's, or the estimate, labelled as one (#704)
  const rows: [string, string, boolean][] = [["M&M code", sub?.tu_values_mm_code ?? "—", true], ["New list price", rand(sub?.tu_values_list_price), false],
    [valueLabel("trade", v.estimate), rand(v.trade), false], [valueLabel("retail", v.estimate), rand(v.retail), false]];
  return (
    <Panel>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <TransUnionLogo height={20} color={C.white} />
        <Text style={[body(400), s.l13, { color: C.sand }]}>{sub?.tu_values_fetched_at ? `Vehicle values · updated ${dayMonth(sub.tu_values_fetched_at)}` : "Vehicle values"}</Text>
      </View>
      {v.estimate ? <View style={{ marginTop: 8, zIndex: 2 }} testID="tu-values-estimate"><EstimateTag answered={v.answered} /></View> : null}
      <Rows>
        {rows.map(([k, v, code]) => (
          <Row key={k} label={k} value={<Text style={code ? [mono, { fontSize: 18, lineHeight: 24, color: C.white }] : [heading(600), { fontSize: 18, lineHeight: 27, color: C.white }]}>{v}</Text>} />
        ))}
      </Rows>
    </Panel>
  );
}

export const LOGOS: Record<string, number> = {
  autotrader: require("@/assets/images/logos/autotrader.png"),
  webuycars: require("@/assets/images/logos/webuycars.png"),
  carscoza: require("@/assets/images/logos/carscoza.png"),
};

/** The live listing counts and prices, each by its site's logo. Read only: no listing link is approved for cover
 *  agents yet (review #234). */
export function Listings({ sites, compact }: { sites: SiteSummary[]; compact?: boolean }) {
  return (
    <Section title="Live listings" compact={compact}>
      <View style={compact ? undefined : { gap: 8 }}>
        {sites.map((x) => (
          <View key={x.site} style={compact ? s.compactSite : s.site}>
            <Image source={LOGOS[x.site]} style={compact ? [s.logo, s.compactLogo] : s.logo} resizeMode="cover" accessibilityIgnoresInvertColors />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[body(600), { fontSize: 16, lineHeight: 20, color: C.white }, compact && s.l13]}>{x.label}</Text>
              <Text style={[body(400), compact ? s.l12 : s.l13, { color: C.sand }]}>
                {x.loading ? "Looking…" : x.count != null ? `${countText(x)}${x.price ? ` · median ${randK(x.price)}` : ""}` : "No figures yet"}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </Section>
  );
}

export const facts = (sub: any, closes: string) => {
  const v = carValues(sub); // the estimate, when it stands in, is labelled as one (#704)
  return [
    [v.estimate ? "Est. trade" : "Trade", rand(v.trade)], [v.estimate ? "Est. retail" : "Retail", rand(v.retail)],
    ["Recon est.", rand(reconTotal(sub))], ["Closes", closes || "—"],
  ];
};

export { km };

const s = StyleSheet.create({
  summaryRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: 6,
    borderBottomWidth: 1, borderColor: C.mist },
  summaryText: { ...body(400), color: C.white, fontSize: 15, lineHeight: 20, flexShrink: 1 },
  summaryValue: { ...body(500), textAlign: "right" },
  subjectToView: { ...body(700), fontSize: 16, lineHeight: 24, paddingVertical: 6 },
  score: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 3 },
  notice: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 6 },
  compactPanel: { paddingHorizontal: 14, paddingVertical: 10, gap: 6, flexGrow: 1, borderColor: C.fog },
  compactHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, borderBottomWidth: 1, borderBottomColor: C.mist, paddingBottom: 7 },
  compactTitle: { ...body(700), color: C.white, fontSize: 21, lineHeight: 26, flexShrink: 1 },
  compactLabel: { ...TYPE.textXs, color: C.paper },
  compactValue: { ...body(600), color: C.white, fontSize: 16, lineHeight: 23 },
  compactTotal: { ...body(700), color: C.white, fontSize: 23, lineHeight: 30 },
  compactRates: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 5 },
  compactRate: { flexGrow: 1, padding: 6, borderWidth: 1, borderColor: C.mist, borderRadius: 6 },
  site: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void },
  compactSite: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.mist },
  logo: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.white },
  compactLogo: { width: 30, height: 30, borderRadius: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  l12: { fontSize: 12, lineHeight: 18 },
  l13: { fontSize: 14, lineHeight: 21 },
  bandTag: { borderRadius: 999, paddingVertical: 3, paddingHorizontal: 10 },
  marker: { position: "absolute", top: -4, width: 16, height: 16, marginLeft: -8, borderRadius: 8, borderWidth: 2 },
  overall: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 8, borderWidth: 1 },
  rate: { flex: 1, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1 },
  kv: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 7, borderBottomWidth: 1 },
  bullet: { flexDirection: "row", gap: 8, paddingVertical: 6, borderBottomWidth: 1 },
  sq: { width: 6, height: 6, marginTop: 7 },
  idle: { padding: 12, borderWidth: 1, borderStyle: "dashed" },
  report: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 9, borderBottomWidth: 1 },
});
