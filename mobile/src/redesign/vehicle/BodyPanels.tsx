import React, { useEffect, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { PANELS, photographedParts, photoSlots, type MarkedPanel } from "@/src/features/submit/options";
import { photoUri } from "@/src/utils/vehicle-detail";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { body, TYPE } from "../fonts";
import { dayMonthTime } from "../format";
import { PhotoFailed } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { InteractivePanelDiagram, PanelDiagram, PanelReadings, ViewSwitcher, viewFor, type ConditionView } from "../submit/PanelMap";
import { C, useDesk } from "../tokens";
import { Btn, Row } from "../ui";
import { ds } from "./desktopStyles";

/** A panel's photo, with the loading mark until it is there: never an empty block, nor another panel's photo (#943). */
function PanelPhoto({ uri, name }: { uri: string; name: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (state === "failed") return <View style={s.photo}><PhotoFailed onRetry={() => setState("loading")} /></View>;
  return <View style={s.photo}>
    <Image source={{ uri }} resizeMode="contain" style={StyleSheet.absoluteFill} onLoad={() => setState("ready")} onError={() => setState("failed")}
      accessibilityLabel={`Valuation photo of ${name}`} testID="captured-panel-photo" />
    {state === "loading" ? <View style={[StyleSheet.absoluteFill, s.waiting]} testID="panel-photo-loading"><TradeAppLoading size="small" /></View> : null}
  </View>;
}

/** Fetch the owner's existing photo links only after choosing to view a photo. */
type Captures = Record<string, { at: string; take_on: boolean }>;

function Photos({ slots, photos, name, captures }: {
  slots: string[]; photos: Record<string, string>; name: string; captures: Captures;
}) {
  return <View style={s.thumbs}>{slots.map(key => {
    const capture = captures[key];
    return <View key={key} style={{ flex: 1, minWidth: 95, gap: 4 }}>
      {photos[key] ? <PanelPhoto uri={photoUri(photos[key])} name={name} />
        : <Text style={s.note}>The photo is unavailable.</Text>}
      <Text style={s.note}>{capture && !capture.take_on ? "Added " + dayMonthTime(capture.at) : "At take-on"}</Text>
    </View>;
  })}</View>;
}

function usePhotoLinks(photoSubId?: string, now = false) {
  const [captures, setCaptures] = useState<Captures>({});
  const [requested, setRequested] = useState(now);
  const [photos, setPhotos] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!photoSubId || !requested || photos || error) return;
    const request = new AbortController();
    apiFetch(`/api/submissions/${encodeURIComponent(photoSubId)}/panel-photos`, { signal: request.signal }).then(
      result => {
        if (!request.signal.aborted) {
          setCaptures(result.panel_captures ?? {});
          setPhotos(result.panel_photos ?? {});
        }
      },
      () => { if (!request.signal.aborted) setError(true); },
    );
    return () => request.abort();
  }, [requested, photos, error, photoSubId]);

  return { captures, photos, error, setError, setRequested };
}

function CapturedPanels({ marks, editedAt, photoIds, photoSubId, desk, valet, start = null }: {
  valet?: number; start?: string | null;
  marks: MarkedPanel[]; editedAt?: string; photoIds: string[]; photoSubId?: string; desk: boolean;
}) {
  const [selected, select] = useState<string | null>(start);
  const { photos, captures, error, setError, setRequested } = usePhotoLinks(photoSubId, start != null && photographedParts(photoIds).includes(start));
  const panelName = PANELS.find(([key]) => key === selected)?.[1];
  const canView = !!photoSubId && photoIds.length > 0;
  const pins = photographedParts(photoIds);
  const [view, setView] = useState<ConditionView>(() => !marks.length && valet != null ? "detailing" : viewFor(start ?? marks[0]?.panel));
  const slots = selected ? photoSlots(selected).filter(key => photoIds.includes(key)) : [];
  const choose = (panel: string) => {
    setView(viewFor(panel));
    select(panel);
    if (canView && pins.includes(panel)) setRequested(true);
  };
  const photo = panelName && selected ? <View style={s.photoBlock}>
    <Text accessibilityRole="header" style={s.heading}>{panelName}</Text>
    {!slots.length ? <Text style={s.note}>No photo attached to this panel.</Text>
      : error ? <Btn small kind="graphite" label="Try loading photos again" onPress={() => setError(false)} />
      : photos ? <Photos slots={slots} photos={photos} name={panelName} captures={captures} />
      : <View style={s.loading}><TradeAppLoading size="small" /><Text style={s.note}>Loading panel photo…</Text></View>}
  </View> : null;

  if (canView && !desk && selected && pins.includes(selected)) {
    return <View style={s.stacked}>
      <Btn small kind="graphite" icon="back" label="Back to panel map" onPress={() => select(null)} />
      {canView ? photo : null}
    </View>;
  }

  const openDash = () => { select(null); setView("dashboard"); };
  return <View style={s.stacked}>
    <ViewSwitcher valet={valet} marks={marks} view={view} change={next => { select(null); setView(next); }} />
    {view === "detailing" ? <>
      {canView ? <InteractivePanelDiagram marks={marks} valet={valet} view={view} selected={selected} photoPanels={pins} onSelect={choose} />
        : <PanelDiagram marks={marks} valet={valet} view={view} />}
      {canView ? photo : null}
    </> : <View style={desk ? s.sideBySide : s.stacked}>
      {canView ? <InteractivePanelDiagram view={view} openDash={openDash} marks={marks} selected={selected} photoPanels={pins} centered={!desk}
        onSelect={choose} />
        : <PanelDiagram view={view} openDash={openDash} marks={marks} selected={selected} centered={!desk} />}
      <View style={s.readings}>
        <Text accessibilityRole="header" style={s.heading}>{editedAt ? "Current vehicle condition" : "Recorded when the vehicle was added"}</Text>
        {editedAt ? <Text style={s.note}>Updated {dayMonthTime(editedAt)}</Text> : null}
        <PanelReadings marks={marks} selected={selected} onSelect={choose} empty={editedAt ? "No panels marked." : "No panels were marked during capture."} />
        {canView && !selected ? <Text style={s.note}>{desk ? "Click" : "Tap"} a panel with a camera pin to see its photo.</Text> : null}
        {canView ? photo : null}
      </View>
    </View>}
  </View>;
}

const NO_PHOTO_IDS: string[] = [];

export type Captured = {
  valet?: number; panels?: MarkedPanel[] | null; unseen?: boolean; editedAt?: string; photoIds?: string[]; photoSubId?: string;
};
/** The marks to show; null when the car's condition was never captured. */
export const captured = ({ panels, unseen, editedAt }: Captured) =>
  Array.isArray(panels) && (!unseen || panels.length || editedAt) ? panels : null;

/** The full condition window. `start` opens it on one part. */
export function ConditionSheet({ open, onClose, start, valet, marks, editedAt, photoIds = NO_PHOTO_IDS, photoSubId }: Omit<Captured, "panels" | "unseen"> & {
  open: boolean; onClose: () => void; start?: string | null; marks: MarkedPanel[] | null;
}) {
  const desk = useDesk();
  return <Sheet open={open} onClose={onClose} title="Vehicle condition" width={1000} accent={C.sky} testID="body-panel-details">
    {open && (marks || valet != null || (photoSubId && photoIds.length)) ? (
      <CapturedPanels valet={valet} start={start} key={photoSubId} marks={marks ?? []} editedAt={editedAt} photoSubId={photoSubId} photoIds={photoIds} desk={desk} />
    ) : open ? <Text style={s.note}>No condition details were captured for this vehicle.</Text> : null}
  </Sheet>;
}

export function BodyPanels({ compact, ...props }: Captured & { compact?: boolean }) {
  const { valet } = props;
  const [open, setOpen] = useState(false);
  const marks = captured(props);
  const count = (marks?.length ?? 0) + (valet == null ? 0 : 1);
  const summary = count ? count + " marked" : marks ? "None marked" : "—";

  return (
    <>
      <Row compact={compact} label={compact ? <Text style={ds.rowLabel}>Vehicle condition</Text> : "Vehicle condition"} testID="recon-panels" value={
        <View style={s.action}>
          <Text style={compact ? ds.rowValue : s.summary}>{summary}</Text>
          {compact ? <Btn small label="View condition" onPress={() => setOpen(true)} testID="view-body-panels" style={s.compact} textStyle={ds.buttonText} />
            : <Btn small kind="graphite" icon="eye" label="View condition" onPress={() => setOpen(true)} testID="view-body-panels" />}
        </View>
      } />
      <ConditionSheet open={open} onClose={() => setOpen(false)} valet={valet} marks={marks} editedAt={props.editedAt}
        photoIds={props.photoIds} photoSubId={props.photoSubId} />
    </>
  );
}

const s = StyleSheet.create({
  action: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, flexShrink: 1 },
  compact: { minHeight: 28, marginVertical: -4, borderRadius: 8 }, // the row stays as high as its neighbours
  summary: { ...body(600), fontSize: 14, lineHeight: 21, color: C.white },
  sideBySide: { flexDirection: "row", alignItems: "flex-start", gap: 24 },
  stacked: { gap: 16 },
  readings: { flex: 1, minWidth: 0, paddingTop: 4 },
  heading: { ...body(700), fontSize: 16, lineHeight: 23, color: C.white },
  note: { ...TYPE.textMd, color: C.sand },
  photoBlock: { gap: 8, borderTopWidth: 1, borderColor: C.mist, paddingTop: 10, marginTop: 10 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: "100%", aspectRatio: 1.5, maxHeight: 225, borderRadius: 8, backgroundColor: C.void, overflow: "hidden" },
  waiting: { alignItems: "center", justifyContent: "center" },
  loading: { flexDirection: "row", alignItems: "center", gap: 8 },
});
