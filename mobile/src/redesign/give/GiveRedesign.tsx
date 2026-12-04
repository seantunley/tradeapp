/** Give cover (05): browse on desktop (1024 and wider, web) or phone; a car opens its detail over the list. */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { COLUMN } from "../tokens";
import { CarDetailView } from "./CarDetailView";
import type { GiveCar } from "./filters";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
import { PingCard, type Ping } from "./SavedSearches";
import { useGiveCover } from "./useGiveCover";

export function GiveRedesign() {
  const g = useGiveCover();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const [ping, setPing] = useState<Ping>(null);
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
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

  const open = (c: GiveCar) => { setDone([]); setOpenCar(c); setOpened((n) => n + 1); };
  const close = () => { setOpenCar(null); setDone([]); setOpened((n) => n + 1); g.reload(); };
  /** Move on from the car just given or declined, in the queue as it is now (not when the write started). */
  const processed = (id: string, message: string) => {
    g.flash(message);
    const q = latest.current;
    const i = q.findIndex((c) => c.id === id);
    const next = i < 0 ? null : q[i + 1] ?? q[i - 1] ?? null;
    if (next) {
      setDone((d) => [...d, id]);
      setOpenCar(next);
      g.reload();
    } else close();
  };
  const Screen = wide ? GiveDesktop : GiveMobile;
  return (
    <>
      <Screen g={g} open={open} flash={g.flashText} onFlashX={g.unflash} onPing={setPing} />
      <PingCard ping={ping} onClose={() => setPing(null)} onView={(c) => { setPing(null); const found = g.res.find((x) => x.id === c.id); if (found) open(found); }} />
      <CarDetailView cars={queue} car={car} session={`${scope}#${opened}`} tab={g.tab} wide={wide}
        onPick={setOpenCar} onClose={close} onProcessed={processed} />
    </>
  );
}
