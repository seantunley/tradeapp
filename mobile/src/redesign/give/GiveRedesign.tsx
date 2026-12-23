/**
 * Give cover (Car Feed #478). Desktop (web, 960 and wider): the trading table, a row opening in place under itself
 * with the cover form (#615); its "Details, reports and photos" goes to the full car page. Phone: the
 * one-car feed with its own vehicle detail, filters and cover form.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";

import { useIsFocused } from "expo-router";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useScopeKey } from "../useScopeKey";
import { useDesk } from "../tokens";
import { CarDetailView } from "./CarDetailView";
import type { GiveCar } from "./filters";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
import { OpenCar } from "./OpenCar";
import { PingCard, type Ping } from "./SavedSearches";
import { useGiveCover } from "./useGiveCover";
import { MakeMenu } from "./MakeMenu";
import { PreferenceSetup } from "./PreferenceSetup";

export function GiveRedesign() {
  const scope = useScopeKey();
  return <GiveScreen key={scope} scope={scope} />;
}

function GiveScreen({ scope }: { scope: string }) {
  const focused = useIsFocused();
  const g = useGiveCover();
  useScreenPerformance("cover_queue", g.hasData, !!g.error);
  const wide = useDesk();
  const [ping, setPing] = useState<Ping>(null);
  const [dismissed, setDismissed] = useState(false);
  // The open car by identity (review #234): a reload that reorders or drops cars never moves the selection.
  const [openCar, setOpenCar] = useState<GiveCar | null>(null);
  // The car open under its row in the desktop table.
  const [sel, setSel] = useState<GiveCar | null>(null);
  // Cars given or declined since the detail opened: Previous / Next skip them before the reload drops them.
  const [done, setDone] = useState<string[]>([]);
  const [draftAmounts, setDraftAmounts] = useState<Record<string, number | null | undefined>>({});
  // Each opening of the detail is a session; its loads and writes are ignored once another starts.
  const [opened, setOpened] = useState(0);
  // Another user or acting dealership: the open car belongs to the old one, so the detail closes.
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setOpenCar(null);
    setSel(null);
    setDone([]);
    setDraftAmounts({});
    setOpened((n) => n + 1);
  }
  // Another list: the car open in the table belonged to the last one.
  const view = wide && g.savedOnly ? "saved" : g.tab;
  const [seenTab, setSeenTab] = useState(view);
  if (seenTab !== view) {
    setSeenTab(view);
    setSel(null);
  }
  const queue = useMemo(() => g.res.filter((c) => !done.includes(c.id)), [g.res, done]);
  const latest = useRef(queue);
  useEffect(() => { latest.current = queue; });
  const car = openCar ? queue.find((c) => c.id === openCar.id) ?? openCar : null;
  const selCar = sel ? queue.find((c) => c.id === sel.id) ?? sel : null;
  const { reading } = g;
  const read = selCar?.id ?? null;
  useEffect(() => { if (wide) reading?.(read); }, [wide, reading, read]); // the phone's feed tells its own
  const session = `${scope}#${opened}`;
  // The opening shown under its row now: this session and the car, while its row is listed.
  const shownRow = useRef("");
  useEffect(() => { shownRow.current = selCar && queue.some((c) => c.id === selCar.id) ? `${session}:${selCar.id}` : ""; });

  const open = (c: GiveCar) => { setDone([]); setOpenCar(c); setOpened((n) => n + 1); };
  const close = () => { setOpenCar(null); setDone([]); setOpened((n) => n + 1); g.reload(); };
  /** The car after `id` in the queue as it is now (not when the write started). */
  const after = (id: string) => {
    const q = latest.current;
    const i = q.findIndex((c) => c.id === id);
    return i < 0 ? null : q[i + 1] ?? q[i - 1] ?? null;
  };
  /** Move on from the car just given or declined in the detail. */
  const processed = (id: string, message: string) => {
    g.flash(message);
    const next = after(id);
    if (next) {
      setDone((d) => [...d, id]);
      setOpenCar(next);
      g.reload();
    } else close();
  };
  /**
   * The same in the desktop table: the next car opens under its row. Only for the opening still shown (review #618):
   * a write that answers after its row was shut, switched (A → B → A too), filtered out, or the list or dealership
   * changed moves nothing on. The list catches up with that car on its next refresh.
   */
  const processedRow = (id: string, message: string, from: string) => {
    if (`${from}:${id}` !== shownRow.current) return;
    setDraftAmounts(amounts => ({ ...amounts, [id]: undefined }));
    g.flash(message);
    const next = after(id);
    setDone((d) => [...d, id]);
    setSel(next);
    setOpened((n) => n + 1);
    g.reload();
  };
  /** A row opens in place; its row again shuts it (app.js gopen). */
  const select = (c: GiveCar) => { setSel(selCar?.id === c.id ? null : c); setOpened((n) => n + 1); };
  return (
    <>
      {wide ? (
        <GiveDesktop g={g} flash={g.flashText} onFlashX={g.unflash} onPing={setPing} openId={selCar?.id ?? null} onSelect={select}
          renderOpen={(c) => <OpenCar key={`${session}:${c.id}`} car={c} tab={g.savedOnly ? (c.declined_at ? "declined" : c.my_cover ? "given" : "waiting") : g.tab} session={session} onProcessed={processedRow} saved={g.savedCars}
            draft={{ amount: draftAmounts[c.id], edit: change => setDraftAmounts(amounts => ({ ...amounts, [c.id]: change(amounts[c.id]) })) }} />} />
      ) : (
        <GiveMobile g={g} open={open} />
      )}
      {focused && g.tuning ? <MakeMenu key={g.tuning} name={g.tuning} g={g} /> : null}
      {focused && g.picks !== undefined && (g.editing || (g.picks === null && !dismissed && !openCar && !sel && !g.savedOnly && g.tab === "waiting")) ? (
        <PreferenceSetup learn={g.learning} initial={g.picks} cars={g.waitingCars}
          cancel={() => { setDismissed(true); g.edit(false); }} saved={g.savePicks} />
      ) : null}
      <PingCard ping={ping} onClose={() => setPing(null)} onView={(c) => {
        setPing(null);
        const found = g.res.find((x) => x.id === c.id);
        if (found && wide) { setSel(found); setOpened((n) => n + 1); } else if (found) open(found);
      }} />
      {wide ? null : <CarDetailView cars={queue} car={car} session={session} onPick={setOpenCar} onClose={close} onProcessed={processed} />}
    </>
  );
}
