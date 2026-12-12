import React from "react";
import { StyleSheet, View } from "react-native";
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
  if (desk && user?.role === "dealer") {
    return (
      <DealerDialogs>
        <View style={[s.workspace, desktopViewport.frame]}>
          <SkipLink />
          <DealerSidebar />
          <MainArea style={[s.content, desktopViewport.column]}>{children}</MainArea>
        </View>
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
