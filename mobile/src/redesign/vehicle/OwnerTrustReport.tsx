import React, { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { body, TYPE } from "../fonts";
import { parseRand, rand } from "../format";
import { InfoTip } from "../InfoTip";
import { NavIcon } from "../NavIcon";
import { C, CONTROL, useDesk } from "../tokens";
import { TrustReportSheet } from "../TrustReportSheet";
import { Btn, Field } from "../ui";
import { bestCoverId } from "./model";
import type { VehicleScreen } from "./useVehicleScreen";

function selection(id: string, reference: string, offer: boolean, covers: boolean, external: boolean, leaveOut: string[]) {
  const internal = covers || external;
  const query = [...(internal ? [!offer && "include_offer=false", !covers && "include_covers=false",
    external && "include_external=true"] : []), ...leaveOut.map(code => "leave_out=" + code)].filter(Boolean);
  const file = (internal ? "valuation-dealer-file.pdf" : offer ? "valuation-with-offer.pdf" : "valuation.pdf")
    + (query.length ? "?" + query.join("&") : "");
  const suffix = internal ? (offer ? "_Dealer_File" : "_Dealer_File_Covers_Only") : offer ? "_Customer_Offer" : "";
  return {
    path: "/api/submissions/" + encodeURIComponent(id) + "/" + file,
    filename: ("TradeApp_Trust_Report_" + (reference || id) + suffix + ".pdf").replace(/[^A-Za-z0-9._-]+/g, "_"),
    label: "Trust Report" + (offer ? " + Purchase Offer" : "") + (covers ? " + Covers Received" : "")
      + (external ? " + External Covers" : ""),
    internal,
  };
}

// The Trust Report's reports (backend GET/POST /api/submissions/{id}/trust-report/sections, #1479). No prices here.
type Section = { code: string; label: string; detail: string; reason?: string;
  state: "included" | "arriving" | "available" | "unavailable" };
type Sections = { sections: Section[]; arriving: boolean; errors?: Record<string, string> };
const SECTION_NOTE = { included: "Included in this Trust Report", arriving: "On its way", leftOut: "Left out of this PDF" } as const;
const ORDER_FAILED = "These reports couldn’t be ordered just now. Nothing was charged. Please try again.";

/** The car's reports for its Trust Report: read when the builder opens (a status read, never an order), again when
 *  the history arrives, and every 20 s, at most 15 minutes, while the tyres and recall analysis is being made. */
function useSections(id: string, historyArriving: boolean) {
  const [sections, setSections] = useState<Sections | null>(null);
  const path = "/api/submissions/" + encodeURIComponent(id) + "/trust-report/sections";
  const load = useCallback(() => {
    apiFetch(path).then((res: Sections) => setSections(res))
      .catch(() => {});  // silent-ok: apiFetch reports it; the builder still offers the PDF with the reports it has
  }, [path]);
  useEffect(() => { load(); }, [load, historyArriving]);
  const tyres = sections?.sections.find(r => r.code === "tyres")?.state === "arriving";
  useEffect(() => {
    if (!tyres) return;
    let polls = 0;
    const t = setInterval(() => { polls += 1; if (polls > 45) clearInterval(t); load(); }, 20000);
    return () => clearInterval(t);
  }, [tyres, load]);
  const order = async (codes: string[]) => {
    const res: Sections = await apiFetch(path, { method: "POST", body: JSON.stringify({ sections: codes }) });
    setSections(res);
    return res;
  };
  return { sections, order };
}

function Option({ name, detail, reason, checked, saving, toggle, testID, locked }: {
  name: string; detail: string; reason?: string; checked: boolean; saving: boolean; toggle: () => void; testID: string;
  locked?: boolean;
}) {
  const disabled = !!reason || saving || !!locked;
  const desk = useDesk();
  const [hover, setHover] = useState(false);
  return (
    <View style={s.line} {...(Platform.OS === "web" && reason ? {
      onPointerEnter: () => setHover(true), onPointerLeave: () => setHover(false),
    } : {})}>
      <Pressable accessibilityRole="switch" accessibilityLabel={name} accessibilityHint={reason || detail}
        accessibilityState={{ checked, disabled }} aria-checked={checked} testID={testID} disabled={disabled} onPress={toggle}
        style={({ hovered, focused }: any) => [s.switchRow, disabled && !locked && s.muted,
          !disabled && (hovered || focused) && { backgroundColor: C.wash }]}>
        <View style={s.copy}>
          <Text style={s.label}>{name}</Text>
          <Text style={s.detail}>{hover && reason ? reason : detail}</Text>
        </View>
        <View style={[s.track, checked && s.on]}>
          <View style={[s.thumb, checked && { backgroundColor: CONTROL.selectedText }]} />
        </View>
      </Pressable>
      {reason ? <InfoTip label={"About " + name} text={reason} testID={testID + "-info"} /> : <View style={{ width: desk ? 28 : 44 }} />}
    </View>
  );
}

function Readiness({ screen: x }: { screen: VehicleScreen }) {
  const stage = x.v.cartrust?.ownership_stage;
  const history = stage === "scheduled" ? "History scheduled" : stage === "processing" ? "History processing"
    : x.historyArriving ? "History pending" : "Ownership history";
  const checks = [
    ["Vehicle details", x.sub.make_name && x.sub.model_name],
    ["Valuation", x.valuation != null],
    [history, !x.historyArriving && x.v.cartrust?.status === "completed" && x.v.cartrust.ownership_status === "populated"],
    ["Inspection", !x.sub.unseen && x.condition],
    ["Photos", x.v.carouselPhotos?.length],
  ] as const;
  return <View style={s.checks}>
    {checks.map(([name, ready]) => <View key={name} style={s.check}>
      <NavIcon name={ready ? "check" : "info"} color={ready ? C.green : C.reportGold} size={14} />
      <Text style={s.detail}>{name}{!ready && (name !== history || history === "Ownership history") ? " unavailable" : ""}</Text>
    </View>)}
  </View>;
}

export function OwnerTrustReport({ screen: x }: { screen: VehicleScreen }) {
  const desk = useDesk();
  const [includeOffer, setIncludeOffer] = useState(false);
  const [includeCovers, setIncludeCovers] = useState(false);
  const [includeExternal, setIncludeExternal] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  // Pin the filename, audience and URL together until Edit options unmounts this preview.
  const [preview, setPreview] = useState<ReturnType<typeof selection> | null>(null);
  const offer = x.offer.saved;
  const hasOffer = offer != null && Number.isInteger(offer) && offer > 0;
  const count = x.v.totalCoverOffers ?? x.covers.length;
  // The vehicle page's rule: the highest open cover, never a declined or closed one.
  const best = bestCoverId(x.covers, x.sub.deal);
  const highest = x.covers.find(cover => cover.id === best)?.price_zar;
  const coverIssue = x.v.coversLoadedAt === null ? "Couldn’t check covers. Refresh the vehicle to try again."
    : count > 0 ? undefined : x.v.coversLoadedAt ? "No covers have been received for this vehicle yet." : "Checking for covers…";
  // Managers only (#1478): nobody else is shown the switch, and the server checks it again.
  const outside = x.external.items.length;
  const externalIssue = outside > 0 ? undefined : x.external.loaded ? "No external covers on this vehicle."
    : x.external.error ? "Couldn’t check external covers. Refresh the vehicle to try again." : "Checking for external covers…";
  const offerIssue = hasOffer ? undefined : offer != null ? "Only offers above R 0 can appear in the report."
    : x.canEdit ? "Use Add offer to record My Offer and include it."
    : "Ask a dealership manager to record My Offer on this vehicle.";
  const saving = x.outcome.saving;
  // If a refresh removes a selected extra, require an explicit choice before generating again.
  const missing = (includeOffer && !hasOffer) || (includeCovers && !!coverIssue) || (includeExternal && !!externalIssue);
  const canAdd = x.canEdit && offer == null;
  const editing = draft !== null && canAdd;
  const amount = parseRand(draft ?? "");
  const valid = amount != null && amount > 0 && amount <= 1e12 && /^(?:\d+|\d{1,3}(?:[ ,]\d{3})+)$/.test(draft?.trim() ?? "");
  const save = async () => {
    if (!editing || !valid || saving) return;
    if (await x.outcome.addOffer(amount)) {
      setIncludeOffer(true);
      setDraft(null);
    }
  };
  const { sections, order } = useSections(x.sub.id, x.historyArriving);
  const [picked, setPicked] = useState<string[]>([]);
  const [ordering, setOrdering] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const rows = sections?.sections ?? [];
  const open = rows.filter(r => r.state === "available").map(r => r.code);
  const picks = picked.filter(code => open.includes(code));
  // A report the car has, switched off for this PDF only (#1649): never stored, cancelled or ordered again.
  const [off, setOff] = useState<string[]>([]);
  const leaveOut = rows.filter(r => r.state === "included" && off.includes(r.code)).map(r => r.code);
  const current = preview ?? selection(x.sub.id, x.reference, includeOffer && hasOffer, includeCovers && !coverIssue,
    includeExternal && !externalIssue, leaveOut);
  const flip = (list: string[], code: string) => list.includes(code) ? list.filter(c => c !== code) : [...list, code];
  const blocked = editing || saving || x.historyArriving || missing || ordering || !!sections?.arriving;
  const generate = async () => {
    if (!picks.length) return setPreview(current);
    setOrdering(true);
    setErrors({});
    try {
      const res = await order(picks);
      setPicked([]);
      setErrors(res.errors ?? {});
      x.v.loadSub?.();  // the car's own reports, as ordered
      x.v.loadCartrustStatus?.();  // an ownership order on its way: the vehicle page's history wait (and its poll)
      if (!res.arriving && !Object.keys(res.errors ?? {}).length) setPreview(current);
    } catch (e) {
      setErrors({ all: (e as Error)?.message || ORDER_FAILED });
    } finally {
      setOrdering(false);
    }
  };
  const reports = <View style={s.panel} testID="trust-report-sections">
    <View style={s.panelHead}>
      <View style={s.copy}>
        <Text style={s.label}>Reports in this Trust Report</Text>
        <Text style={s.detail}>{sections ? "Switch a report off to leave it out. New ones are ordered when you generate the PDF."
          : "Checking this car’s reports…"}</Text>
      </View>
      <Btn small kind="graphite" label="Run all" testID="trust-report-run-all"
        disabled={(picks.length === open.length && !leaveOut.length) || ordering || saving}
        onPress={() => { setPicked(open); setOff([]); }} />
    </View>
    {rows.map(r => <React.Fragment key={r.code}>
      <View style={s.divider} />
      <Option name={r.label} testID={"trust-report-section-" + r.code} saving={ordering || saving}
        detail={r.state === "included" ? SECTION_NOTE[off.includes(r.code) ? "leftOut" : "included"]
          : r.reason || (r.state === "arriving" ? SECTION_NOTE.arriving : r.detail)}
        reason={r.state === "unavailable" ? r.reason || "This report isn’t available for this car." : undefined}
        locked={r.state === "arriving"}
        checked={r.state === "included" ? !off.includes(r.code) : r.state === "arriving" || picks.includes(r.code)}
        toggle={() => r.state === "included" ? setOff(flip(off, r.code)) : setPicked(flip(picks, r.code))} />
      {errors[r.code] ? <Text style={[s.warning, s.rowNote]}>{errors[r.code]}</Text> : null}
    </React.Fragment>)}
  </View>;
  const audience = <View style={s.copy} accessibilityLiveRegion="polite">
    <Text style={[s.label, { color: current.internal ? C.reportGold : C.green }]}>
      {current.internal ? "Internal only · Dealer File" : "Customer copy"}
    </Text>
    <Text style={s.detail}>{current.label}</Text>
    {current.internal ? <Text style={s.warning}>Contains dealer names and cover prices. Do not send to customers.</Text> : null}
  </View>;
  const controls = preview ? <View style={s.summary}>
    {audience}
    <Btn small kind="graphite" label="Edit options" icon="edit" testID="trust-report-edit" onPress={() => setPreview(null)} />
  </View> : <View style={s.controls}>
    <View style={s.header}>
      <NavIcon name="vinReports" color={C.green} size={22} />
      <View style={s.copy}>
        <Text style={s.label}>{x.title}</Text>
        <Text style={s.detail}>{x.reference ? x.reference + " · " : ""}Trust Report always included</Text>
      </View>
      <NavIcon name="check" color={C.green} size={18} />
    </View>
    <Readiness screen={x} />
    {reports}
    <View style={s.panel}>
      <Option name="Purchase Offer" detail={offer != null ? rand(offer) : "No offer recorded"} reason={offerIssue}
        testID="trust-report-offer" checked={includeOffer && hasOffer} saving={saving || editing}
        toggle={() => setIncludeOffer(!includeOffer)} />
      {editing ? <View style={s.editor}>
        <Text style={s.detail}>This records My Offer on the vehicle.</Text>
        <View style={s.actions}>
          <View style={s.field}><Field testID="trust-report-offer-amount" accessibilityLabel="My Offer amount" prefix="R"
            keyboardType="number-pad" placeholder="Enter amount" value={draft} onChangeText={setDraft} editable={!saving} /></View>
          <Btn small kind="success" label={saving ? "Saving…" : "Save and include offer"} testID="trust-report-save-offer"
            disabled={!valid || saving} onPress={() => void save()} />
          <Btn small kind="graphite" label="Cancel" disabled={saving} onPress={() => setDraft(null)} />
        </View>
        {draft && !valid ? <Text style={s.warning}>Enter a positive amount in whole rand, up to R 1 000 000 000 000.</Text> : null}
      </View> : canAdd ? <View style={s.editor}>
        <Btn small kind="graphite" icon="plus" label="Add offer"
          testID="trust-report-add-offer" disabled={saving} onPress={() => setDraft("")} />
      </View> : null}
      <View style={s.divider} />
      <Option name="Covers Received" detail={coverIssue || (count + (count === 1 ? " cover" : " covers")
        + (highest != null && count === x.covers.length ? " · Highest " + rand(highest) : "") + " · Internal only")}
        reason={coverIssue} testID="trust-report-covers" checked={includeCovers && !coverIssue} saving={saving || editing}
        toggle={() => setIncludeCovers(!includeCovers)} />
      {x.external.manager ? <>
        <View style={s.divider} />
        <Option name="External Covers" detail={externalIssue || outside + (outside === 1 ? " external cover" : " external covers")
          + " · Internal only"} reason={externalIssue} testID="trust-report-external" checked={includeExternal && !externalIssue}
          saving={saving || editing} toggle={() => setIncludeExternal(!includeExternal)} />
      </> : null}
    </View>
    {missing && !editing ? <Btn small kind="graphite" label="Remove unavailable options" disabled={saving}
      onPress={() => { if (!hasOffer) setIncludeOffer(false); if (coverIssue) setIncludeCovers(false);
        if (externalIssue) setIncludeExternal(false); }} /> : null}
    {x.historyArriving ? <Text style={s.warning}>Wait for vehicle history to arrive before generating the PDF.</Text>
      : sections?.arriving ? <Text style={s.warning}>Your reports are on their way. Generate the PDF once they arrive.</Text>
      : null}
    {errors.all ? <Text style={s.warning}>{errors.all}</Text> : null}
    <View style={s.summary}>{audience}</View>
  </View>;
  return <TrustReportSheet path={preview?.path ?? null} filename={current.filename} editionLabel={current.label}
    ownerCopy={current.internal ? "internal" : "customer"} controls={controls} onClose={x.closeTrustReport}
    builderActions={!preview ? <View style={[s.actions, !desk && s.phone]}>
      <Text style={s.detail}>{picks.length ? "Orders the ticked reports, then opens in preview" : "Opens in preview"}</Text>
      <Btn block={!desk} kind="report" icon="eye" label={ordering ? "Ordering…" : picks.length ? "Order and generate PDF"
        : "Generate PDF"} testID="trust-report-generate" disabled={blocked} onPress={() => void generate()} />
    </View> : undefined} />;
}

const s = StyleSheet.create({
  controls: { gap: 12 },
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  label: { ...TYPE.textSm, ...body(700), color: C.white },
  detail: { ...TYPE.textXs, color: C.sand },
  warning: { ...TYPE.textXs, color: C.reportGold },
  checks: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  check: { flexDirection: "row", alignItems: "center", gap: 4 },
  panel: { backgroundColor: C.slate, borderRadius: 12, borderWidth: 1, borderColor: C.mist,
    ...Platform.select({ web: { boxShadow: "inset 0 1px 0 " + C.washGlyph, backgroundImage: "linear-gradient(165deg, " + C.wash + ", transparent 65%)" } }) },
  divider: { height: 1, backgroundColor: C.washGlyph },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  rowNote: { paddingHorizontal: 14, paddingBottom: 10 },
  line: { flexDirection: "row", alignItems: "center", paddingRight: 8 },
  switchRow: { flex: 1, flexDirection: "row", alignItems: "center", padding: 14, gap: 8, borderRadius: 10 },
  track: { width: 44, height: 25, padding: 3, borderRadius: 14, backgroundColor: CONTROL.surface, borderWidth: 1, borderColor: CONTROL.edge,
    ...Platform.select({ web: { boxShadow: "inset 0 2px 4px " + C.void } }) },
  on: { alignItems: "flex-end", backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
  thumb: { height: 17, width: 17, borderRadius: 9, backgroundColor: CONTROL.inactiveThumb },
  muted: { opacity: 0.58 },
  editor: { alignItems: "flex-start", paddingHorizontal: 14, paddingBottom: 12, gap: 8 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  phone: { flexDirection: "column-reverse", alignItems: "stretch", flexWrap: "nowrap" },
  field: { width: 170, maxWidth: "100%" },
  summary: { flexDirection: "row", gap: 12, alignItems: "center", marginVertical: 6 },
});
