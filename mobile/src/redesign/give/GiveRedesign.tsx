/** Give cover (05): browse on desktop (1024 and wider, web) or phone; a car opens its detail over the list. */
import React, { useState } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { COLUMN } from "../tokens";
import { CarDetailView } from "./CarDetailView";
import { GiveDesktop } from "./GiveDesktop";
import { GiveMobile } from "./GiveMobile";
import { useGiveCover } from "./useGiveCover";

export function GiveRedesign() {
  const g = useGiveCover();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const [index, setIndex] = useState<number | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const open = (c: { id: string }) => setIndex(g.res.findIndex((x) => x.id === c.id));
  const Screen = wide ? GiveDesktop : GiveMobile;
  return (
    <>
      <Screen g={g} open={open} flash={flash} onFlashX={() => setFlash(null)} />
      <CarDetailView
        cars={g.res}
        index={index}
        tab={g.tab}
        wide={wide}
        onIndex={setIndex}
        onClose={() => { setIndex(null); g.reload(); }}
        onDone={setFlash}
      />
    </>
  );
}
