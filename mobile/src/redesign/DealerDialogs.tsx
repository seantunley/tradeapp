import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { body } from "./fonts";
import { DealerDialogContext, type DealerDialog } from "./dealerDialogContext";
import { MORE_LIST } from "./nav";
import { NavIcon } from "./NavIcon";
import { ProfileRedesign } from "./profile/ProfileRedesign";
import { Sheet } from "./Sheet";
import { SupportContent } from "./support/SupportRedesign";
import { C } from "./tokens";
import { Btn } from "./ui";

const titles = { profile: "Profile", help: "Help & support", settings: "Settings" };
const settingsItems = MORE_LIST.filter(item => ["/suppliers", "/privacy", "/why"].includes(item.to));

export function DealerDialogs({ children, enabled = true }: { children: React.ReactNode; enabled?: boolean }) {
  const [dialog, setDialog] = useState<DealerDialog | null>(null);
  const router = useRouter();
  const { logout } = useAuth();
  useEffect(() => { if (!enabled) setDialog(null); }, [enabled]);
  const close = () => setDialog(null);
  const signOut = async () => {
    close();
    await logout();
    router.replace("/(auth)/login");
  };

  return (
    <DealerDialogContext.Provider value={enabled ? setDialog : null}>
      {children}
      {enabled && dialog ? (
        <Sheet open onClose={close} title={titles[dialog]} width={dialog === "settings" ? 440 : 920} testID={`dealer-${dialog}-dialog`}
          accent={dialog === "help" ? C.whatsapp : C.sky} icon={dialog === "help" ? "help" : dialog === "profile" ? "user" : "more"}>
          {dialog === "profile" ? <ProfileRedesign embedded /> : dialog === "help" ? <SupportContent embedded onNavigate={close} /> : (
            <>
              {settingsItems.map(item => (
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
    </DealerDialogContext.Provider>
  );
}

const s = StyleSheet.create({
  item: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: C.mist },
  hover: { backgroundColor: C.slate },
  label: { ...body(600), color: C.white, fontSize: 15, flex: 1 },
  signOut: { alignItems: "flex-start", paddingTop: 16 },
});
