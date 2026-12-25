import React, { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";

import { DealerDialogContext, type DealerDialog, type VehicleSupport, VehicleSupportContext } from "./dealerDialogContext";
import { FindAnything } from "./find/FindAnything";
import { ProfileRedesign } from "./profile/ProfileRedesign";
import { Sheet } from "./Sheet";
import { SupportContent } from "./support/SupportRedesign";
import { C } from "./tokens";
import { useScopeKey } from "./useScopeKey";

const titles = { profile: "Profile & settings", help: "Help centre" };

export function DealerDialogs({ children, enabled = true }: { children: React.ReactNode; enabled?: boolean }) {
  const [dialog, setDialog] = useState<DealerDialog | null>(null);
  const scope = useScopeKey();
  const [vehicle, setVehicle] = useState<(VehicleSupport & { scope: string }) | null>(null);
  const [helpVehicle, setHelpVehicle] = useState<typeof vehicle>(null);
  const register = useCallback((details: VehicleSupport) => {
    const current = { ...details, scope };
    setVehicle(current);
    return () => setVehicle(previous => previous === current ? null : previous);
  }, [scope]);
  const currentVehicle = vehicle?.scope === scope ? vehicle : null;
  const show = (kind: DealerDialog) => { setHelpVehicle(kind === "help" ? currentVehicle : null); setDialog(kind); };
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled);
    if (!enabled) setDialog(null);
  }
  // Ctrl+K (⌘K on a Mac) from any page. A dialog that is already open keeps the keyboard, and what was typed in it.
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled || typeof document === "undefined") return;
    const open = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault(); // the browser's own Ctrl+K leaves the app for its address bar
      if (!document.querySelector('[aria-modal="true"]')) setDialog("find");
    };
    document.addEventListener("keydown", open);
    return () => document.removeEventListener("keydown", open);
  }, [enabled]);
  const close = () => { setDialog(null); setHelpVehicle(null); };
  const visibleVehicle = helpVehicle?.scope === scope ? helpVehicle : null;
  return (
    <DealerDialogContext.Provider value={enabled ? show : null}>
      <VehicleSupportContext.Provider value={{ register, open: currentVehicle ? () => show("help") : null }}>
      {children}
      {dialog === "find" ? enabled ? <FindAnything key={scope} onClose={close} show={show} /> : null : dialog && (enabled || (dialog === "help" && visibleVehicle)) ? (
        <Sheet open onClose={close} title={titles[dialog]} width={dialog === "help" ? 1080 : 920} testID={`dealer-${dialog}-dialog`}
          accent={dialog === "help" ? C.whatsapp : C.sky} icon={dialog === "help" ? "help" : "user"}>
          {dialog === "profile" ? <ProfileRedesign embedded onLeave={close} /> : <SupportContent embedded={enabled} vehicle={visibleVehicle ?? undefined} />}
        </Sheet>
      ) : null}
      </VehicleSupportContext.Provider>
    </DealerDialogContext.Provider>
  );
}
