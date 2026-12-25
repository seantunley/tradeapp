/**
 * The cockpit's menu and header around the pages that have their own route: Operations, the NOC overview and the
 * Backup NOC (#1536). They fill the whole window only as a wall display: with "Full screen" on, or while one of the
 * wall boards is open. Narrower than the wide cockpit, there is no frame, as in the rest of the admin area.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { useCockpitColors } from "@/src/theme/cockpit";
import { AdminBar, BAR_HEIGHT } from "./AdminBar";
import { SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_WIDTH } from "./AdminSidebar";
import { CockpitMenu } from "./CockpitMenu";
import type { AdminDestination } from "./nav";

type Frame = { framed: boolean; width: number; height: number; setWall: (on: boolean) => void };
const FrameContext = createContext<Frame | null>(null);
const nothing = () => undefined;

/** The room a page has: the window without the menu and header around it. */
export function useFrame(): Frame {
  const { width, height } = useWindowDimensions();
  return useContext(FrameContext) ?? { framed: false, width, height, setWall: nothing };
}

/** Fill the window while a wall board is open. */
export function useWallDisplay(on: boolean) {
  const { setWall } = useFrame();
  useEffect(() => {
    setWall(on);
    return () => setWall(false);
  }, [on, setWall]);
}

function useFullScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined" || !document.addEventListener) return;
    const read = () => setOn(!!document.fullscreenElement);
    read();
    document.addEventListener("fullscreenchange", read);
    return () => document.removeEventListener("fullscreenchange", read);
  }, []);
  return on;
}

export function CockpitFrame({ active, rail, children }: {
  active: "operations" | "status" | "backups"; rail?: boolean; children: React.ReactNode;
}) {
  const c = useCockpitColors();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const [wall, setWall] = useState(false);
  const [folded, setFolded] = useState(!!rail);
  const full = useFullScreen();
  const framed = Platform.OS === "web" && width >= 1024 && !wall && !full;

  const navigate = useCallback((to: AdminDestination) => {
    if (to === active) return;
    if (to === "status" || to === "operations" || to === "backups") router.push(("/" + to) as never);
    else if (to === "governance") router.dismissTo("/(app)/governance" as never);
    // Back to the cockpit already open below (#1505), on the section asked for.
    else router.dismissTo({ pathname: "/(app)", params: to === "home" ? {} : { view: to } } as never);
  }, [active, router]);

  const menu = folded ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH;
  const value = useMemo<Frame>(() => ({
    framed, setWall, width: framed ? width - menu : width, height: framed ? height - BAR_HEIGHT : height,
  }), [framed, width, height, menu]);

  // The page keeps its place in the tree, so showing or hiding the frame doesn't start it again.
  return (
    <FrameContext.Provider value={value}>
      <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
        {framed ? <View key="menu" nativeID="trade-admin" style={{ zIndex: 10 }}>
          <CockpitMenu active={active} navigate={navigate} rail={rail} onWidth={setFolded} />
        </View> : null}
        <View key="page" style={{ flex: 1, minWidth: 0 }}>
          {framed ? <AdminBar key="bar" active={active} /> : null}
          <View key="body" style={{ flex: 1, minHeight: 0 }}>{children}</View>
        </View>
      </View>
    </FrameContext.Provider>
  );
}
