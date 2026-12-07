/**
 * My car's pieces shared by the desktop and phone layouts (Car Feed #479, app.js vCar / carDesk / outcomeSheet):
 * the timeline, the state callout, the buy-in, the gauge, the round contact buttons and the two outcome dialogs.
 */
import React, { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { body, heading, TYPE } from "../fonts";
import { Gauge } from "../Gauge";
import { dayMonthYear, parseRand, rand } from "../format";
import { NavIcon, type IconName } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Field, Labelled, Row, Rows } from "../ui";
import { NO_DEAL_REASONS } from "./model";
import type { VehicleScreen } from "./useVehicleScreen";
import { gaugeFigures, telHref, waHref } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** `.timeline`: four steps on a 3px rule, white once reached. */
export function Timeline({ track }: { track: { label: string; sub: string; on: boolean }[] }) {
  return (
    <View style={s.timeline} accessibilityRole="list">
      {track.map((st) => (
        <View key={st.label} style={[s.step, { borderTopColor: st.on ? C.white : C.mist }]} accessibilityLabel={`${st.label}: ${st.sub}${st.on ? "" : " (not yet)"}`}>
          <Text style={[body(700), { fontSize: 14, lineHeight: 20, color: C.white }]}>{st.label}</Text>
          <Text style={[TYPE.textXs, body(400), { color: C.sand }]}>{st.sub}</Text>
        </View>
      ))}
    </View>
  );
}

/** `.round`: a 36 (desktop) or 44 round icon link: call or WhatsApp the covering dealer. */
export function RoundLink({ icon, label, href }: { icon: IconName; label: string; href: string }) {
  const desk = useDesk();
  const size = desk ? 36 : 44;
  return (
    <Pressable onPress={() => void Linking.openURL(href)} accessibilityRole="link" accessibilityLabel={label}
      style={({ hovered }: any) => [s.round, { width: size, height: size }, hovered && { backgroundColor: C.wash }]}>
      <NavIcon name={icon} size={16} color={C.white} />
    </Pressable>
  );
}

export function Contact({ name, phone }: { name: string; phone?: string | null }) {
  if (!phone) return null;
  return (
    <>
      <RoundLink icon="phone" label={`Call ${name} on ${phone}`} href={telHref(phone)} />
      <RoundLink icon="chat" label={`WhatsApp ${name}`} href={waHref(phone)} />
    </>
  );
}

/** The state callout (app.js vCar `state`): awaiting a valuation, ready to sell, sold or no deal. */
export function StateCallout({ x }: { x: VehicleScreen }) {
  if (x.committed) {
    const deal = x.sub?.deal ?? {};
    const price = deal.sale_price_zar ?? deal.purchase_price_zar;
    const when = deal.sold_at || deal.updated_at;
    if (deal.done !== true) return <Callout tone="dim" lead="No deal">{[x.committed.sub, when && dayMonthYear(when)].filter(Boolean).join(" · ")}</Callout>;
    return <Callout tone="ok" lead={`${x.committed.sub}${price ? ` for ${rand(price)}` : ""}`}>{when ? dayMonthYear(when) : undefined}</Callout>;
  }
  if (x.stage === "await") {
    return <Callout tone="dim" lead="Awaiting valuation">Waiting for the TransUnion trade value. Covers show here as dealers place them, and we notify you.</Callout>;
  }
  return <Callout lead="Ready to sell">{`Sell to any dealer below, or record no deal. ${x.validLine ? `${x.validLine}.` : ""}`.trim()}</Callout>;
}

/** The buy-in: inline in the desktop header (`.mc-buyin`, with its info tip), or a panel on the phone. */
export function BuyIn({ x, inline }: { x: VehicleScreen; inline?: boolean }) {
  const [tip, setTip] = useState(false);
  const b = x.buyIn;
  const save = <Btn small label={b.flash ? "Saved" : "Save"} onPress={b.save} disabled={!x.canEdit || x.outcome.saving || !b.dirty} testID="save-buy-in" />;
  const field = (
    <Field testID="buy-in" prefix="R" value={b.text.replace(/^R\s*/, "")} onChangeText={(t) => b.onChange(t.replace(/\D/g, "") ? group(parseRand(t)!) : "")}
      placeholder="0" keyboardType="number-pad" editable={x.canEdit} accessibilityLabel="Buy-in price" style={inline ? { fontSize: 14 } : null} />
  );
  if (!inline) {
    return (
      <View style={{ gap: 10 }}>
        <Text style={sand}>What you paid for it. Private to your dealership.</Text>
        <View style={{ flexDirection: "row", gap: 10 }}><View style={{ flex: 1 }}>{field}</View>{save}</View>
      </View>
    );
  }
  return (
    <View style={s.buyin}>
      <Text style={sand}>Buy-in</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="About the buy-in" accessibilityHint={TIP}
        onHoverIn={() => setTip(true)} onHoverOut={() => setTip(false)} onFocus={() => setTip(true)} onBlur={() => setTip(false)}
        onPress={() => setTip((v) => !v)} style={{ padding: 2 }}>
        <NavIcon name="info" size={16} color={C.sand} />
        {tip ? <Text role="tooltip" style={[s.tip, TYPE.textXs, body(400)]}>{TIP}</Text> : null}
      </Pressable>
      <View style={{ width: 150 }}>{field}</View>
      {save}
    </View>
  );
}
const TIP = "What you paid for this car. Private to your dealership: no other dealer sees it.";

/** "Where the covers sit": the gauge against the TransUnion trade value, with its band and the retail value. */
export function CoverGauge({ x, compact }: { x: VehicleScreen; compact?: boolean }) {
  const trade = x.sub?.tu_values_trade, retail = x.sub?.tu_values_retail;
  const amounts = x.covers.map((c) => c.price_zar);
  const g = x.covers.length ? gaugeFigures(trade, retail, amounts) : null;
  if (!g) return <Text style={sand}>Covers show here against the trade value as they land.</Text>;
  return (
    <View style={compact ? s.gaugeRow : { gap: 8 }}>
      <View style={compact ? { width: 180 } : { alignItems: "center" }}>
        <Gauge min={g.min} max={g.max} lo={g.lo} hi={g.hi} val={trade} dots={amounts} amount={trade} title="TransUnion trade value" caption="Each dot is a cover" />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Rows>
          <Row><View><Text style={[TYPE.textMd, { color: C.sand }]}><Text style={{ color: C.green }}>■ </Text>Close to the trade value</Text><Text style={s.fig}>{`${rand(g.lo)}–${rand(g.hi)}`}</Text></View></Row>
          <Row><View><Text style={[TYPE.textMd, { color: C.sand }]}>Retail value</Text><Text style={s.fig}>{rand(retail ?? null)}</Text></View></Row>
        </Rows>
      </View>
    </View>
  );
}

/** Record a sale (app.js outcomeSheet) and No deal: the outcome saved as before (useOutcome), in the shared dialog. */
export function OutcomeSheets({ x, which, onClose }: { x: VehicleScreen; which: "sale" | "nodeal" | null; onClose: () => void }) {
  const desk = useDesk();
  const o = x.outcome;
  const save = async () => { if (await o.save()) onClose(); };
  const btn = desk ? { minWidth: 140 } : null;
  return (
    <>
      <Sheet open={which === "sale"} onClose={onClose} title="Close the trade" testID="sale-sheet"
        actions={<>
          <Btn kind="primary" block={!desk} style={btn} label={o.chosen ? `Save: sold to ${o.chosen.name}` : "Choose who bought it"}
            onPress={save} disabled={!o.canSave || o.saving} testID="save-outcome" />
          <Btn block={!desk} style={btn} label="Cancel" onPress={onClose} />
        </>}>
        <Text style={[TYPE.textMd, { color: C.sand }]}>{x.title}</Text>
        <Text nativeID="buyer-label" style={sand}>Who bought it?</Text>
        {o.stale ? <Text testID="buyer-stale" role="alert" style={[TYPE.textSm, { color: C.amber }]}>The cover you picked is no longer open or has changed. Choose again.</Text> : null}
        <View role="radiogroup" aria-labelledby="buyer-label" style={{ gap: 8 }}>
          {o.options.map((b) => {
            const on = b.key === o.chosen?.key;
            return (
              <Pressable key={b.key} onPress={() => o.setDraft({ outcome: "done", buyer: b.key, final: null })} testID={`buyer-${b.key}`}
                accessibilityRole="radio" accessibilityState={{ checked: on }} aria-checked={on}
                style={[s.choice, { borderColor: on ? C.white : C.mist }]}>
                <View style={[s.dot, on && { backgroundColor: C.white }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[body(600), { fontSize: 16, lineHeight: 22, color: C.white }]}>{b.name}</Text>
                  {b.sub ? <Text numberOfLines={1} style={sand}>{b.sub}</Text> : null}
                </View>
                {b.price ? <Text style={s.fig}>{rand(b.price)}</Text> : <Text style={sand}>Enter the price</Text>}
              </Pressable>
            );
          })}
        </View>
        <Labelled label="Agreed price" hint="Change the price if you agreed a different amount.">
          <Field testID="agreed-price" prefix="R" value={o.final ? group(o.final) : ""} placeholder="Enter price" keyboardType="number-pad"
            onChangeText={(v) => o.setDraft({ outcome: "done", final: parseRand(v) ?? 0 })} />
        </Labelled>
      </Sheet>
      <Sheet open={which === "nodeal"} onClose={onClose} title="No deal" testID="nodeal-sheet"
        actions={<>
          <Btn kind="primary" block={!desk} style={btn} label="Record no deal" onPress={save} disabled={!o.canSave || o.saving} testID="save-nodeal" />
          <Btn block={!desk} style={btn} label="Cancel" onPress={onClose} />
        </>}>
        <Text style={[TYPE.textMd, { color: C.sand }]}>{`What happened with the ${x.title}?`}</Text>
        <View role="radiogroup" aria-label="What happened">
          <Chips>{NO_DEAL_REASONS.map((r) => <Chip key={r} label={r} on={o.draft.reason === r} onPress={() => o.setDraft({ outcome: "nodeal", reason: r })} testID={`reason-${r}`} />)}</Chips>
        </View>
      </Sheet>
    </>
  );
}

const s = StyleSheet.create({
  timeline: { flexDirection: "row", gap: 8 },
  step: { flex: 1, minWidth: 0, borderTopWidth: 3, paddingTop: 8 },
  round: { borderRadius: 999, borderWidth: 1.5, borderColor: C.mist, alignItems: "center", justifyContent: "center" },
  buyin: { flexDirection: "row", alignItems: "center", gap: 8, zIndex: 5 },
  tip: { position: "absolute", bottom: 26, right: -10, width: 260, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist, color: C.white },
  gaugeRow: { flexDirection: "row", alignItems: "center", gap: 20 },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 8, paddingHorizontal: 14, borderWidth: 1.5, borderRadius: 14 },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: C.white },
});
