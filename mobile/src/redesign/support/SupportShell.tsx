import React from "react";
import { StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/src/context/AuthContext";
import { DealerSidebar } from "../DealerSidebar";
import { DealerDialogs } from "../DealerDialogs";
import { MainArea, SkipLink } from "../SkipLink";
import { C, useDesk } from "../tokens";
import { PublicBar } from "./PublicBar";
import { desktopViewport } from "../ScrollRegion";

export function SupportShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const desk = useDesk();
  // Keep the help centre mounted through a rotation. Resizing must not discard a ticket draft.
  if (user?.role === "dealer") {
    return (
      <DealerDialogs enabled={desk}>
        <SafeAreaView edges={desk ? [] : ["top"]} style={[s.workspace, desk && desktopViewport.frame]}>
          {desk ? <SkipLink /> : null}
          {desk ? <DealerSidebar /> : null}
          <MainArea style={[s.content, desk && desktopViewport.column]}>
            {desk ? null : <PublicBar />}
            {children}
          </MainArea>
        </SafeAreaView>
      </DealerDialogs>
    );
  }
  return (
    <SafeAreaView edges={desk ? [] : ["top"]} style={s.content}>
      <PublicBar />
      {children}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  workspace: { flex: 1, flexDirection: "row", backgroundColor: C.void },
  content: { flex: 1, minWidth: 0, backgroundColor: C.void },
});
