/**
 * Give cover (Car Feed #478). Desktop (web, 960 and wider): the trading table or blocks; a car opens on its own page
 * (#1536: the same page wherever it is opened from). Phone: the one-car feed with its own vehicle detail, filters and
 * cover form.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";

import { useIsFocused, useRouter } from "expo-router";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useScopeKey } from "../useScopeKey";
import { useDesk } from "../tokens";
import { CarDetailView } from "./CarDetailView";
import type { GiveCar } from "./filters";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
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
  // Cars given or declined since the detail opened: Previous / Next skip them before the reload drops them.
  const [done, setDone] = useState<string[]>([]);
  // Each opening of the detail is a session; its loads and writes are ignored once another starts.
  const [opened, setOpened] = useState(0);
  // Another user or acting dealership: the open car belongs to the old one, so the detail closes.
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setOpenCar(null);
    setDone([]);
    setOpened((n) => n + 1);
  }
  const queue = useMemo(() => g.res.filter((c) => !done.includes(c.id)), [g.res, done]);
  const latest = useRef(queue);
  useEffect(() => { latest.current = queue; });
  const car = openCar ? queue.find((c) => c.id === openCar.id) ?? openCar : null;
  const session = `${scope}#${opened}`;
  const router = useRouter();
  const page = (c: { id: string }) => router.push(`/cover/${c.id}` as never);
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
  return (
    <>
      {wide ? (
        <GiveDesktop g={g} flash={g.flashText} onFlashX={g.unflash} onPing={setPing} open={page} />
      ) : (
        <GiveMobile g={g} open={open} />
      )}
      {focused && g.tuning ? <MakeMenu key={g.tuning} name={g.tuning} g={g} /> : null}
      {focused && g.picks !== undefined && (g.editing || (g.picks === null && !dismissed && !openCar && !g.savedOnly && g.tab === "waiting")) ? (
        <PreferenceSetup learn={g.learning} initial={g.picks} cars={g.waitingCars}
          cancel={() => { setDismissed(true); g.edit(false); }} saved={g.savePicks} />
      ) : null}
      <PingCard ping={ping} onClose={() => setPing(null)} onView={(c) => {
        setPing(null);
        const found = g.res.find((x) => x.id === c.id);
        if (wide) page(c); else if (found) open(found);
      }} />
      {wide ? null : <CarDetailView cars={queue} car={car} session={session} onPick={setOpenCar} onClose={close} onProcessed={processed} />}
    </>
  );
}
