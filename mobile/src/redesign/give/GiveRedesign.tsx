/** Give cover (05): browse on desktop (1024 and wider, web) or phone; a car opens its detail over the list. */
import React, { useState } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { COLUMN } from "../tokens";
import { CarDetailView } from "./CarDetailView";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
import { PingCard, type Ping } from "./SavedSearches";
import { useGiveCover } from "./useGiveCover";

export function GiveRedesign() {
  const g = useGiveCover();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const [index, setIndex] = useState<number | null>(null);
  const [ping, setPing] = useState<Ping>(null);
  const open = (c: { id: string }) => {
    const i = g.res.findIndex((x) => x.id === c.id);
    if (i >= 0) setIndex(i);
  };
  const Screen = wide ? GiveDesktop : GiveMobile;
  return (
    <>
      <Screen g={g} open={open} flash={g.flashText} onFlashX={g.unflash} onPing={setPing} />
      <PingCard ping={ping} onClose={() => setPing(null)} onView={(c) => { setPing(null); open(c); }} />
      <CarDetailView
        cars={g.res}
        index={index}
        tab={g.tab}
        wide={wide}
        onIndex={setIndex}
        onClose={() => { setIndex(null); g.reload(); }}
        onDone={g.flash}
      />
    </>
  );
}
