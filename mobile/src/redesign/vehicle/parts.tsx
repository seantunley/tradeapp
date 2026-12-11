/**
 * My car's pieces shared by the desktop and phone layouts (Car Feed #479, app.js vCar / carDesk / outcomeSheet):
 * the timeline, the state callout, the buy-in, the gauge, the round contact buttons and the two outcome dialogs.
 */
import React, { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { SUBMISSION_STATUS } from "../carStatus";
import { body, heading, TYPE } from "../fonts";
import { Gauge } from "../Gauge";
import { ago, dayMonthYear, parseRand, rand } from "../format";
import { InfoIcon } from "../InfoIcon";
import { NO_LABEL_BUBBLE } from "../InfoTip";
import { NavIcon, type IconName } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Field, Labelled, Row, Rows, Tag } from "../ui";
import { buyInLocked, coverPlace, feedBanner, NO_DEAL_REASONS, type Cover } from "./model";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverStatus, gaugeFigures, telHref, waHref } from "./view";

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

/** app.js feedLine: "In the live feed until 12 Dec" or "No longer in the live feed", from the server's feed_until (#454). */
export const feedLine = (sub: any) => { const b = feedBanner(sub?.feed_until); return b ? `${b.title}.` : ""; };

/** A cover's dealer cell: name, where and when it was placed, and its tag (Bought, Declined or Highest). */
export function DealerCell({ c, best, deal, now }: { c: Cover; best: boolean; deal: any; now: number }) {
  const st = coverStatus(c, deal);
  const declined = c.status === "declined";
  return (
    <View style={{ minWidth: 0, opacity: declined ? 0.6 : 1 }}>
      <Text style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{c.agent_name || "Dealer"}</Text>
      <Text style={sand}>{declined && deal?.done == null ? "You declined this cover. The dealer can give you another price while the car is in the live feed."
        : [coverPlace(c), `placed ${ago(c.updated_at || c.created_at, now).toLowerCase()}`].filter(Boolean).join(" · ")}</Text>
      {st.bought ? <Tag label="Bought" tone="green" style={s.tag} /> : declined ? <Tag label="Declined" tone="dim" style={s.tag} />
        : best ? <Tag label="Highest" style={s.tag} /> : null}
    </View>
  );
}

/** A cover's Status (or Result, once the deal is closed) cell: what became of it, Declined, or Open. */
export function StatusCell({ c, deal }: { c: Cover; deal: any }) {
  const st = coverStatus(c, deal);
  return <Text testID={st.result ? `cover-result-${c.id}` : undefined} style={[TYPE.textSm, { color: C[st.tone], textAlign: "right" }]}>{st.text}</Text>;
}

/** The submission state and its next action or recorded outcome. */
export function StateCallout({ x }: { x: VehicleScreen }) {
  if (x.committed) {
    const deal = x.sub?.deal ?? {};
    const price = deal.sale_price_zar ?? deal.purchase_price_zar;
    const when = deal.sold_at || deal.updated_at;
    if (deal.done !== true) return <Callout tone="dim" lead={x.statusBadge.label}>{[x.committed.sub, when && dayMonthYear(when)].filter(Boolean).join(" · ")}</Callout>;
    return <Callout tone="ok" lead={x.statusBadge.label}>{[x.committed.sub + (price ? ` for ${rand(price)}` : ""), when && dayMonthYear(when)].filter(Boolean).join(" · ")}</Callout>;
  }
  if (x.stage === "await") {
    return <Callout tone="dim" lead={x.statusBadge.label}>Covers show here as dealers place them. We’ll notify you when you receive one.</Callout>;
  }
  return <Callout lead={x.statusBadge.label}>{[`Covers stay open until you record the outcome. Choose ${SUBMISSION_STATUS.done.label} or ${SUBMISSION_STATUS.nodeal.label} to record what happened.`, feedLine(x.sub)].filter(Boolean).join(" ")}</Callout>;
}

/** The quoted offer and the actual buy-in have independent saves. A done deal locks the recorded buy-in (#463). */
export function DealerPrices({ x, inline }: { x: VehicleScreen; inline?: boolean }) {
  return (
    <View style={{ gap: 8, minWidth: 0, flexShrink: 1 }}>
      <DealerPrice x={x} inline={inline} kind="offer" />
      <DealerPrice x={x} inline={inline} kind="buyIn" />
    </View>
  );
}

function DealerPrice({ x, inline, kind }: { x: VehicleScreen; inline?: boolean; kind: "offer" | "buyIn" }) {
  const [tip, setTip] = useState(false);
  const offer = kind === "offer";
  const label = offer ? "My Offer" : "Buy-in";
  const hint = offer ? "Your purchase offer to the customer. You can include it in the Trust Report." : "What you actually paid for the vehicle.";
  const testID = offer ? "my-offer" : "buy-in";
  const price = x[kind];
  if (!offer && buyInLocked(x.sub?.deal)) {
    return (
      <View style={[s.buyin, !inline && { justifyContent: "space-between" }]} testID="buy-in-locked">
        <Text style={[sand, inline && s.priceLabel]}>{label}</Text>
        <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{rand(price.saved)}</Text>
        <Text style={sand}>Locked: the deal is done</Text>
      </View>
    );
  }
  const save = <Btn small label={price.flash ? "Saved" : "Save"} onPress={price.save} disabled={!x.canEdit || x.outcome.saving || !price.dirty} testID={`save-${testID}`} accessibilityLabel={`Save ${label}`} />;
  const field = (
    <Field testID={testID} prefix="R" value={price.text.replace(/^R\s*/, "")} onChangeText={(t) => price.onChange(t.replace(/\D/g, "") ? group(parseRand(t)!) : "")}
      placeholder="0" keyboardType="number-pad" editable={x.canEdit} accessibilityLabel={label} style={inline ? { fontSize: 14 } : null} />
  );
  if (!inline) {
    return (
      <View style={{ gap: 10 }}>
        <Text style={sand}>{label} · {hint}</Text>
        <View style={{ flexDirection: "row", gap: 10 }}><View style={{ flex: 1 }}>{field}</View>{save}</View>
      </View>
    );
  }
  return (
    <View style={s.buyin}>
      <Text style={[sand, s.priceLabel]}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`About ${label}`} accessibilityHint={hint} {...NO_LABEL_BUBBLE}
        onHoverIn={() => setTip(true)} onHoverOut={() => setTip(false)} onFocus={() => setTip(true)} onBlur={() => setTip(false)}
        onPress={() => setTip((v) => !v)} hitSlop={8} style={{ padding: 6 }}>
        <InfoIcon active={tip} />
        {tip ? <Text role="tooltip" style={[s.tip, TYPE.textXs, body(400)]}>{hint}</Text> : null}
      </Pressable>
      <View style={{ width: 150 }}>{field}</View>
      {save}
    </View>
  );
}

/** "Where the covers sit": the gauge against the TransUnion trade value, with its band and the retail value. */
export function CoverGauge({ x, compact }: { x: VehicleScreen; compact?: boolean }) {
  const trade = x.tu.trade, retail = x.tu.retail;  // never an older price as current (#571)
  const amounts = x.covers.map((c) => c.price_zar);
  const g = x.covers.length ? gaugeFigures(trade, retail, amounts) : null;
  if (!g || trade == null) return <Text style={sand}>Covers show here against the trade value as they land.</Text>;
  const est = x.tu.estimate; // measured against the estimated trade, labelled as one (#704)
  return (
    <View style={compact ? s.gaugeRow : { gap: 8 }}>
      <View style={compact ? { width: 180 } : { alignItems: "center" }}>
        <Gauge min={g.min} max={g.max} lo={g.lo} hi={g.hi} val={trade} retail={retail ?? undefined} dots={amounts} amount={trade}
          title={est ? "Estimated trade value" : "TransUnion trade value"} caption={est ? "Estimate · each dot is a cover" : "Each dot is a cover"} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Rows>
          <Row><View><Text style={[TYPE.textMd, { color: C.sand }]}><Text style={{ color: C.green }}>■ </Text>{est ? "Close to the estimated trade value" : "Close to the trade value"}</Text><Text style={s.fig}>{`${rand(g.lo)}–${rand(g.hi)}`}</Text></View></Row>
          <Row><View><Text style={[TYPE.textMd, { color: C.sand }]}>{est ? "Estimated retail" : "Retail value"}</Text><Text style={s.fig}>{rand(retail ?? null)}</Text></View></Row>
        </Rows>
      </View>
    </View>
  );
}

/** Deal done (app.js outcomeSheet) and No deal: the outcome saved as before (useOutcome), in the shared dialog. */
export function OutcomeSheets({ x, which, onClose }: { x: Pick<VehicleScreen, "outcome" | "title">; which: "sale" | "nodeal" | null; onClose: () => void }) {
  const desk = useDesk();
  const o = x.outcome;
  // Not returned to the press: the dialog closes when the save answers, whichever layout is showing by then.
  const save = () => { void o.save().then((ok) => { if (ok) onClose(); }); };
  const btn = desk ? { minWidth: 140 } : null;
  return (
    <>
      <Sheet open={which === "sale"} onClose={onClose} title="Close the trade" testID="sale-sheet" accent={C.green} icon="check"
        actions={<>
          <Btn kind="success" block={!desk} style={btn} label={o.chosen ? `Save: sold to ${o.chosen.name}` : "Choose who bought it"}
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
      <Sheet open={which === "nodeal"} onClose={onClose} title={SUBMISSION_STATUS.nodeal.label} testID="nodeal-sheet" accent={C.amber} icon="info"
        actions={<>
          <Btn kind="warning" block={!desk} style={btn} label="Record no deal" onPress={save} disabled={!o.canSave || o.saving} testID="save-nodeal" />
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
  buyin: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, zIndex: 5 },
  priceLabel: { minWidth: 60 },
  tip: { position: "absolute", bottom: 32, left: -60, width: 240, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist, color: C.white },
  tag: { marginTop: 4 },
  gaugeRow: { flexDirection: "row", alignItems: "center", gap: 20 },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 8, paddingHorizontal: 14, borderWidth: 1.5, borderRadius: 14 },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: C.white },
});
