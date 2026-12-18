import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { authGeneration } from "@/src/context/authGeneration";
import { pickImage } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { uploadInBackground, useHeldUploads } from "@/src/utils/photoUploads";
import { EXTRAS, EXTRAS_OTHER_MAX, manualCategories, manualValet, RECON_CATEGORIES, SERVICE_HISTORY, panelConditions, panelError, panelCostTotal, photographedParts, photosOfMarkedPanels, type MarkedPanel } from "@/src/features/submit/options";
import { TYPE } from "../fonts";
import { reconRand } from "../format";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { Box, Grid, Pill, PillRow, Pills, Select } from "../submit/controls";
import { type Area, AREAS, OVERALL, PILL_SCORE, PILLS, pillOf, PRESET, type Pill as PillName } from "../submit/model";
import { PanelEditor, PartPhotos, useConditionNavigation, ViewSwitcher } from "../submit/PanelMap";
import { C, useDesk } from "../tokens";
import { Btn, Field } from "../ui";
import { useConditionEdit, type AreaRatings, type ConditionOwner, type ConditionPatch } from "./useConditionEdit";

type Editor = ReturnType<typeof useConditionEdit>;
type Snapshot = NonNullable<Editor["initial"]>;

function ConfirmCoverChange({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const pending = editor.confirmation;
  if (!pending) return null;
  const cancel = () => { if (!editor.saving) editor.cancel(); };
  const confirm = async () => {
    if (await editor.save(pending.patch, pending.token)) onClose();
  };
  const covers = pending.count === 1 ? "1 active cover" : `all ${pending.count} active covers`;
  return <Sheet open title="Vehicle condition changed" icon="info" accent={C.amber} width={490}
    onClose={cancel} testID="confirm-cover-change" actions={<>
      <Btn kind="graphite" label="Cancel" disabled={editor.saving} onPress={cancel} testID="keep-covers" />
      <Btn kind="primary" label={editor.saving ? "Saving…" : "Change and cancel covers"}
        disabled={editor.saving} onPress={() => void confirm()} testID="cancel-covers" />
    </>}>
    <View style={{ gap: 12 }}>
      {pending.changed && <Text accessibilityRole="alert" style={s.error}>The covers changed while you were reviewing them. Please confirm again.</Text>}
      <Text style={s.item}>Changing this will cancel {covers} on this vehicle. The covering dealers will be told to check the vehicle again.</Text>
      <Text style={s.note}>This affects the valuation. Each cancellation will appear in the deal log. The vehicle will be open for covers again, and its days there start again.</Text>
    </View>
  </Sheet>;
}

function EditActions({ editor, dirty, valid = true, onCancel, onSave }: {
  editor: Editor; dirty: boolean; valid?: boolean; onCancel: () => void; onSave: () => void;
}) {
  return <>
    {editor.error ? <Text accessibilityRole="alert" style={s.error}>{editor.error}</Text> : null}
    <Text style={s.note}>Saved changes are recorded in the audit trail.</Text>
    <View style={s.actions}>
      <Btn kind="graphite" label="Cancel" disabled={editor.saving} onPress={onCancel} />
      <Btn kind="primary" label={editor.saving ? "Saving…" : "Save changes"} icon="check"
        disabled={!dirty || !valid || editor.saving || editor.stale} onPress={onSave} />
    </View>
  </>;
}

function LoadState({ error }: { error: string }) {
  return error
    ? <Text accessibilityRole="alert" style={s.error}>{error}</Text>
    : <View style={s.loading}><TradeAppLoading size="small" /><Text style={s.note}>Loading details…</Text></View>;
}

type PanelPhotos = { photoIds?: string[]; photo?: (panel: string, name: string, slots: string[]) => React.ReactNode };

export function EditPanelsSheet({ owner, onClose, photoIds, photo }: PanelPhotos & { owner: ConditionOwner; onClose: () => void }) {
  const editor = useConditionEdit(owner);
  const [draft, setDraft] = useState<MarkedPanel[] | null>(null);
  const desk = useDesk();
  const initial = editor.initial?.marked_panels ?? [];
  const marks = draft ?? initial;
  const navigation = useConditionNavigation(marks, initial[0]?.panel);
  const [staged, setStaged] = useState<Record<string, string>>({});
  useHeldUploads(useMemo(() => Object.values(staged), [staged]));
  const [picking, setPicking] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const saved = editor.initial?.panel_photo_ids ?? photoIds ?? [];
  const additions = photosOfMarkedPanels(staged, marks);
  const hasPhotos = Object.keys(additions).length > 0;
  const pick = async (slot: string, source?: "gallery") => {
    if (picking || editor.saving || editor.stale || editor.generation !== authGeneration()) return;
    setPicking(true);
    setPhotoError("");
    try {
      const uri = await pickImage(source);
      if (uri && mounted.current && editor.generation === authGeneration()) {
        setStaged(previous => ({ ...previous, [slot]: uri }));
        // The background upload endpoint is dealer-only. Admin edits send the image with the PATCH.
        if (!owner.admin) uploadInBackground(uri);
      }
    } catch {
      if (mounted.current && editor.generation === authGeneration()) setPhotoError("Couldn’t open the camera or gallery. Try again.");
    } finally {
      if (mounted.current) setPicking(false);
    }
  };
  const remove = (slot: string) => setStaged(previous => {
    const next = { ...previous };
    delete next[slot];
    return next;
  });
  const valet = manualValet(editor.initial?.reconditioning_items ?? []);
  const count = marks.length + (valet == null ? 0 : 1);
  const incomplete = panelError(marks);
  const total = panelCostTotal(marks) + (editor.initial?.reconditioning_items ?? [])
    .reduce((sum, row) => sum + (row.body_panel ? 0 : row.amount_zar ?? 0), 0);
  const dirty = hasPhotos || !!draft && (marks.length !== initial.length || marks.some((mark, i) => {
    const old = initial[i];
    return mark.panel !== old.panel || mark.microns !== old.microns || mark.recon_zar !== old.recon_zar
      || mark.note !== old.note || mark.other !== old.other || mark.tread_mm !== old.tread_mm
      || panelConditions(mark).join() !== panelConditions(old).join();
  }));
  const save = async () => {
    if (!incomplete && await editor.save({ marked_panels: marks, ...(hasPhotos ? { panel_photos: additions } : {}) })) onClose();
  };
  return <Sheet open onClose={() => !editor.saving && onClose()} title="Vehicle condition" width={1040}
    headerControl={desk && editor.initial ? <View style={{ marginTop: 12 }} pointerEvents={editor.saving ? "none" : "auto"}>
      <ViewSwitcher marks={marks} view={navigation.view} change={navigation.change} valet={valet} />
    </View> : null}
    titleDetail={desk && editor.initial ? count + " marked" : undefined} testID="edit-body-panels"
    actions={editor.initial ? <View style={[s.panelFooter, !desk && { flexDirection: "column" }]}>
      <View style={s.audit}>
        <NavIcon name="clock" color={C.paper} size={15} />
        <Text style={[s.note, { flexShrink: 1 }]}>Changes are recorded in the audit trail</Text>
      </View>
      <Text style={[TYPE.textSm, { color: C.white, textAlign: "center" }]}>
        {!desk ? <Text testID="condition-marked-total">{count} marked  ·  </Text> : null}Total recon  <Text style={[TYPE.textMd, { color: C.green }]}>{reconRand(total)}</Text></Text>
      <View style={s.panelButtons}>
        <Btn small={!desk} kind="graphite" label="Cancel" disabled={editor.saving} onPress={onClose} />
        <Btn small={!desk} kind="success" label={editor.saving ? "Saving…" : "Save changes"} icon="check"
          disabled={!dirty || !!incomplete || editor.saving || editor.stale || picking} onPress={() => void save()} />
      </View>
    </View> : undefined}>
    <ConfirmCoverChange editor={editor} onClose={onClose} />
    {editor.initial ? <>
      {editor.error ? <Text accessibilityRole="alert" style={s.error}>{editor.error}</Text> : null}
      <View pointerEvents={editor.saving ? "none" : "auto"}>
        {photoError ? <Text accessibilityRole="alert" style={s.error}>{photoError}</Text> : null}
        <PanelEditor inSheet valet={valet} navigation={navigation} marks={marks} setMarks={setDraft} desk={desk}
          photoPanels={photographedParts([...saved, ...Object.keys(additions)])}
          attachment={(panel, name) => {
            const existing = photo?.(panel, name, saved);
            return marks.some(mark => mark.panel === panel)
              ? <PartPhotos panel={panel} name={name} saved={saved} existing={existing}
                photos={additions} pick={pick} remove={remove} busy={picking} />
              : existing;
          }} />
      </View>
    </> : <LoadState error={editor.error} />}
  </Sheet>;
}

const UNRECORDED = "Not recorded";
const FROM_RATINGS = "Use recorded ratings";
const RATINGS = [FROM_RATINGS, ...OVERALL.map(([value]) => value)];
const SERVICES = [UNRECORDED, ...SERVICE_HISTORY];

function withCurrent(options: string[], value: string | null) {
  return value && !options.includes(value) ? [...options, value] : options;
}

const reconDraft = (lines: Snapshot["reconditioning_items"]) => lines.map((line, i) => ({
  key: i, index: i as number | undefined, category: line.category || line.label || "", area: line.area ?? "",
  amount: line.amount_zar == null ? "" : String(line.amount_zar),
}));
type DraftLine = ReturnType<typeof reconDraft>[number];

function validAmount(value: string) {
  return /^\d+(?:\.\d{1,2})?$/.test(value) && Number(value) > 0 && Number(value) <= 100_000_000;
}

function draftUpdate(line: DraftLine, original?: DraftLine) {
  return {
    ...(line.index !== undefined ? { index: line.index } : {}),
    ...(line.category !== original?.category ? { category: line.category } : {}),
    ...(line.area.trim() !== (original?.area ?? "") ? { area: line.area.trim() || null } : {}),
    ...(line.amount !== original?.amount ? { amount_zar: Number(line.amount) } : {}),
  };
}

const areaKey = (area: Area) => `${area}_condition` as const;
const recordedRatings = (from: AreaRatings) =>
  Object.fromEntries(AREAS.map(([area]) => [areaKey(area), from[areaKey(area)] ?? null])) as AreaRatings;

function ConditionForm({ initial, editor, onClose }: { initial: Snapshot; editor: Editor; onClose: () => void }) {
  const desk = useDesk();
  const existing = reconDraft(initial.reconditioning_items);
  const [condition, setCondition] = useState(initial.overall_condition);
  const recorded = recordedRatings(initial);
  const [ratings, setRatings] = useState(recorded);
  // The band the car was saved with keeps its stored number, also after another band was tried, so undoing changes nothing.
  const rated = (area: Area, pill: PillName) => (pillOf(recorded[areaKey(area)]) === pill ? recorded[areaKey(area)] : PILL_SCORE[pill]);
  /** A new overall word fills the four areas in, as Submit does; going back to the saved word brings its ratings back. */
  const pickCondition = (word: string | null) => {
    setCondition(word);
    if (word === initial.overall_condition) setRatings(recorded);
    else if (word && PRESET[word]) setRatings(Object.fromEntries(AREAS.map(([area], i) =>
      [areaKey(area), rated(area, PRESET[word][i])])) as AreaRatings);
  };
  const [service, setService] = useState(initial.service_history);
  const [extras, setExtras] = useState(initial.extras_fitted ?? []);
  const [other, setOther] = useState(initial.extras_other ?? "");
  const linked = initial.reconditioning_items.filter(line => !!line.body_panel);
  const manual = existing.filter(line => !initial.reconditioning_items[line.key].body_panel);
  const [lines, setLines] = useState(manual);
  const [nextKey, setNextKey] = useState(existing.length);
  const updateLine = (key: number, update: Partial<DraftLine>) =>
    setLines(rows => rows.map(row => row.key === key ? { ...row, ...update } : row));

  const recon = lines.map(line => draftUpdate(line, line.index == null ? undefined : existing[line.index]));
  const reconChanged = recon.length !== manual.length || recon.some((line, i) => line.index !== manual[i].index || Object.keys(line).length > 1);
  const patch: ConditionPatch = {
    ...(condition !== initial.overall_condition ? { overall_condition: condition } : {}),
    ...(initial.unseen ? {} : Object.fromEntries(AREAS.map(([area]) => areaKey(area))
      .filter(key => ratings[key] !== recorded[key]).map(key => [key, ratings[key]])) as Partial<AreaRatings>),
    ...(service !== initial.service_history ? { service_history: service } : {}),
    ...(EXTRAS.some(extra => extras.includes(extra) !== !!initial.extras_fitted?.includes(extra)) ? { extras_fitted: extras } : {}),
    ...(other.trim() !== (initial.extras_other ?? "") ? { extras_other: other.trim() || null } : {}),
    ...(reconChanged ? { reconditioning_items: recon } : {}),
  };
  const valid = lines.every(line => {
    const original = line.index == null ? undefined : existing[line.index];
    return (line.category === original?.category || RECON_CATEGORIES.some(category => category === line.category))
      && (line.amount === original?.amount || validAmount(line.amount));
  });
  const panelTotal = linked.reduce((sum, row) => sum + (row.amount_zar ?? 0), 0);
  const total = lines.reduce((sum, line) => sum + (Number(line.amount) || 0), panelTotal);
  return <View style={s.form}>
    <View style={desk ? s.columns : s.form}>
      <Box label="Overall condition" style={desk ? s.option : undefined}>
        <Select title="Overall condition" testID="edit-overall" options={withCurrent(RATINGS, condition)} value={condition ?? FROM_RATINGS}
          onChange={value => pickCondition(value === FROM_RATINGS ? null : value)} />
      </Box>
      <Box label="Service history" style={desk ? s.option : undefined}>
        <Select title="Service history" options={withCurrent(SERVICES, service)} value={service ?? UNRECORDED}
          onChange={value => setService(value === UNRECORDED ? null : value)} />
      </Box>
    </View>
    {initial.unseen ? null : <View style={{ gap: 10 }}>
      <Grid cols={desk ? 2 : 1}>
        {AREAS.map(([area, label]) => <Box key={area} label={label}>
          <Pills label={label} options={PILLS} value={pillOf(ratings[areaKey(area)])} testID={`edit-rate-${area}`}
            onChange={pill => setRatings(current => ({ ...current, [areaKey(area)]: rated(area, pill as PillName) }))} />
        </Box>)}
      </Grid>
      <Text style={s.note}>Choosing an overall condition fills these in. Change any that differ.</Text>
    </View>}
    <PillRow label="Extras fitted">
      {EXTRAS.map(extra => <Pill key={extra} label={extra} on={extras.includes(extra)}
        onPress={() => setExtras(current => current.includes(extra) ? current.filter(value => value !== extra) : [...current, extra])} />)}
    </PillRow>
    <Box label="Other extras">
      <Field value={other} onChangeText={setOther} maxLength={EXTRAS_OTHER_MAX} placeholder="Optional" />
    </Box>
    <View style={s.reconHeader}>
      <Text accessibilityRole="header" style={s.heading}>Reconditioning items</Text>
      <Btn small kind="graphite" icon="plus" label="Add item" disabled={editor.saving} onPress={() => {
        setLines(rows => [...rows, { key: nextKey, index: undefined, category: "", area: "", amount: "" }]);
        setNextKey(key => key + 1);
      }} />
    </View>
    <Text style={s.note}>Add valet and other detailing services in Vehicle condition.</Text>
    {linked.length ? <View style={s.line}>
      <Text style={s.note}>Included automatically. Edit these costs in Vehicle condition.</Text>
      {linked.map(line => <View key={line.body_panel} style={s.reconHeader}>
        <Text style={s.item}>{line.area}</Text>
        <Text style={s.item}>{reconRand(line.amount_zar ?? 0)}</Text>
      </View>)}
    </View> : null}
    {lines.length ? lines.map((line, i) => (
      <View key={line.key} style={s.line}>
        <View style={s.reconHeader}>
          <Text style={s.item}>Item {i + 1}</Text>
          <Btn small kind="graphite" label="Remove" accessibilityLabel={`Remove reconditioning item ${i + 1}`}
            disabled={editor.saving} onPress={() => setLines(rows => rows.filter(row => row.key !== line.key))} />
        </View>
        <View style={desk ? s.columns : s.form}>
          <Box label="Category" style={desk ? s.option : undefined}>
            <Select title={`Category for item ${i + 1}`} options={withCurrent(manualCategories(line.category), line.category)}
              value={line.category || null} placeholder="Choose a category" onChange={category => updateLine(line.key, { category })} />
          </Box>
          <Box label="Area or description" style={desk ? s.option : undefined}>
            <Field accessibilityLabel={`Area for item ${i + 1}`} value={line.area} maxLength={60}
              placeholder={initial.reconditioning_items[line.index ?? -1]?.description || "Optional"}
              onChangeText={area => updateLine(line.key, { area })} />
          </Box>
          <Box label="Estimated cost (R)" style={desk ? s.cost : undefined}>
            <Field accessibilityLabel={`Estimated cost for item ${i + 1}`} value={line.amount} keyboardType="decimal-pad"
              onChangeText={amount => updateLine(line.key, { amount: amount.replace(/\s/g, "").replace(",", ".") })} />
          </Box>
        </View>
      </View>
    )) : linked.length ? null : <Text style={s.note}>No reconditioning items.</Text>}
    <View style={s.reconHeader}><Text style={s.heading}>Recon estimate</Text><Text style={s.heading}>{reconRand(total)}</Text></View>
    {!valid ? <Text style={s.note}>Choose a category and enter a cost above R 0 for each new item. Costs can use up to two decimal places.</Text> : null}
    <EditActions editor={editor} dirty={Object.keys(patch).length > 0} valid={valid} onCancel={onClose}
      onSave={async () => { if (await editor.save(patch)) onClose(); }} />
  </View>;
}

export function EditConditionSheet({ owner, onClose }: { owner: ConditionOwner; onClose: () => void }) {
  const editor = useConditionEdit(owner);
  return <Sheet open onClose={() => !editor.saving && onClose()} title="Edit condition & recon" width={780}
    icon="edit" accent={C.sky} testID="edit-condition-recon">
    <ConfirmCoverChange editor={editor} onClose={onClose} />
    {editor.initial ? <ConditionForm initial={editor.initial} editor={editor} onClose={onClose} /> : <LoadState error={editor.error} />}
  </Sheet>;
}

const s = StyleSheet.create({
  form: { gap: 16 },
  panelFooter: { width: "100%", gap: 10, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  panelButtons: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  audit: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  columns: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  option: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  cost: { flexGrow: 0.7, flexBasis: 0, minWidth: 0 },
  reconHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 },
  line: { gap: 10, padding: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 10 },
  heading: { ...TYPE.textMd, fontWeight: "700", color: C.white },
  item: { ...TYPE.textSm, fontWeight: "700", color: C.white },
  note: { ...TYPE.textSm, color: C.sand },
  error: { ...TYPE.textSm, color: C.amber },
  loading: { flexDirection: "row", alignItems: "center", gap: 10 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: C.mist },
});
