import React, { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { body } from "./fonts";
import { DealerDialogContext, type DealerDialog, type VehicleSupport, VehicleSupportContext } from "./dealerDialogContext";
import { FindAnything } from "./find/FindAnything";
import { dealerTools, MORE_LIST } from "./nav";
import { NavIcon } from "./NavIcon";
import { ProfileRedesign } from "./profile/ProfileRedesign";
import { Sheet } from "./Sheet";
import { SupportContent } from "./support/SupportRedesign";
import { C } from "./tokens";
import { Btn } from "./ui";
import { useScopeKey } from "./useScopeKey";

const titles = { profile: "Profile", help: "Help centre", settings: "Settings" };
const settingsItems = MORE_LIST.filter(item => ["/vin-reports", "/suppliers"].includes(item.to));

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
  const router = useRouter();
  const { logout, user } = useAuth();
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
  const signOut = async () => {
    close();
    await logout();
    router.replace("/(auth)/login");
  };

  return (
    <DealerDialogContext.Provider value={enabled ? show : null}>
      <VehicleSupportContext.Provider value={{ register, open: currentVehicle ? () => show("help") : null }}>
      {children}
      {dialog === "find" ? enabled ? <FindAnything key={scope} onClose={close} show={show} /> : null : dialog && (enabled || (dialog === "help" && visibleVehicle)) ? (
        <Sheet open onClose={close} title={titles[dialog]} width={dialog === "settings" ? 440 : dialog === "help" ? 1080 : 920} testID={`dealer-${dialog}-dialog`}
          accent={dialog === "help" ? C.whatsapp : C.sky} icon={dialog === "help" ? "help" : dialog === "profile" ? "user" : "more"}>
          {dialog === "profile" ? <ProfileRedesign embedded onLeave={close} /> : dialog === "help" ? <SupportContent embedded={enabled} vehicle={visibleVehicle ?? undefined} /> : (
            <>
              {dealerTools(settingsItems, user).map(item => (
                <Pressable key={item.to} role="link" onPress={() => { close(); router.push(item.to as never); }}
                  style={({ hovered }) => [s.item, hovered && s.hover]} testID={`dealer-setting-${item.to.slice(1)}`}>
                  <NavIcon name={item.icon} size={18} color={C.paper} />
                  <Text style={s.label}>{item.label}</Text>
                  <NavIcon name="chevron" size={17} color={C.sand} />
                </Pressable>
              ))}
              <View style={s.signOut}><Btn kind="danger" label="Sign out" onPress={signOut} testID="dealer-settings-sign-out" /></View>
            </>
          )}
        </Sheet>
      ) : null}
      </VehicleSupportContext.Provider>
    </DealerDialogContext.Provider>
  );
}

const s = StyleSheet.create({
  item: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: C.mist },
  hover: { backgroundColor: C.slate },
  label: { ...body(600), color: C.white, fontSize: 15, flex: 1 },
  signOut: { alignItems: "flex-start", paddingTop: 16 },
});
