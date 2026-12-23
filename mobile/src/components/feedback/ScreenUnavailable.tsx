/**
 * On the web every screen is a file of its own, fetched when it is first opened. When that fails, only that screen says so:
 * the rest of the app stays open behind it, with any unfinished vehicle (#1499). It is set on the root Stack as the boundary
 * of each screen; the root ErrorBoundary would replace the whole app instead.
 *
 * It fetches the file again by itself when the screen is opened again or the connection returns, and on "Try again". The
 * page is reloaded only for a file that a newer web version has replaced, and by itself only when no unsaved work is open.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useIsFocused } from "expo-router";
import { useRouteNode } from "expo-router/build/Route";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { siteAnswers } from "@/src/utils/connection";
import { reportError } from "@/src/utils/reportError";
import { unsavedWork } from "@/src/utils/unsavedWork";
import { isStaleCode, reloadAllowed } from "./ErrorBoundary";
import { FullNotice } from "./FullNotice";

export function ScreenUnavailable({ error }: { error: Error }) {
  if (Platform.OS !== "web" || !isStaleCode(error)) throw error; // a real crash: the root ErrorBoundary's
  return <OpenAgain error={error} />;
}

function OpenAgain({ error }: { error: Error }) {
  const c = useThemeColors();
  const node = useRouteNode();
  const focused = useIsFocused();
  const [Screen, setScreen] = useState<React.ComponentType | null>(null);
  const [why, setWhy] = useState<"connection" | "update" | null>(null);
  const busy = useRef(false);

  const open = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setWhy(null);
    try {
      const loaded = (await node?.loadRoute())?.default as React.ComponentType | undefined;
      if (!loaded) throw error;
      setScreen(() => loaded);
    } catch {
      if (!(await siteAnswers())) setWhy("connection");
      else if (!unsavedWork() && reloadAllowed()) {
        reportError("unhandled", error, { action: "reload onto the current web version" });
        window.location.reload();
      } else setWhy("update");
    } finally { busy.current = false; }
  }, [node, error]);

  useEffect(() => {
    if (Screen || !focused) return;
    const now = setTimeout(open, 0);
    window.addEventListener("online", open);
    return () => { clearTimeout(now); window.removeEventListener("online", open); };
  }, [Screen, focused, open]);

  if (Screen) return <Screen />;
  if (!why) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.bg }}>
        <TradeAppLoading size="large" accessibilityLabel="Loading screen" />
      </View>
    );
  }
  const update = why === "update";
  const kept = unsavedWork();
  if (update) {
    return <FullNotice testID="screen-unavailable" title="TradeApp has been updated"
      text={`Reload to open this screen.${kept ? " Your unfinished vehicle isn’t saved: go back to it and save it as a draft first." : ""}`}
      action={{ label: "Reload", testID: "screen-reload", onPress: () => window.location.reload() }} />;
  }
  return <FullNotice testID="screen-unavailable" title="No connection"
    text={`This screen couldn’t open. Check your signal and try again.${kept ? " Your unfinished vehicle is still open." : ""}`}
    action={{ label: "Try again", testID: "screen-retry", onPress: open }} />;
}
