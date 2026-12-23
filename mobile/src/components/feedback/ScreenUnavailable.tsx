/**
 * On the web every screen is a file of its own, fetched when it is first opened. When that fails, only that screen says so:
 * the rest of the app stays open behind it, with any unfinished vehicle (#1499). It is set on the root Stack as the boundary
 * of each screen; the root ErrorBoundary would replace the whole app instead.
 *
 * It fetches the file again by itself when the screen is opened again or the connection returns, and on "Try again". The
 * page is reloaded only for a file that a newer web version has replaced, and by itself only when no unsaved work is open.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useIsFocused } from "expo-router";
import { useRouteNode } from "expo-router/build/Route";
import { SafeAreaView } from "react-native-safe-area-context";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { siteAnswers } from "@/src/utils/connection";
import { reportError } from "@/src/utils/reportError";
import { unsavedWork } from "@/src/utils/unsavedWork";
import { isStaleCode, reloadAllowed } from "./ErrorBoundary";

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
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ padding: 24, paddingTop: 48, gap: 12, alignItems: "flex-start" }} testID="screen-unavailable">
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 20, fontWeight: "600" }}>
          {update ? "TradeApp has been updated" : "No connection"}
        </Text>
        <Text accessibilityRole="alert" style={{ color: c.textSecondary, fontSize: 15, lineHeight: 22 }}>
          {update ? "Reload to open this screen." : "This screen couldn’t open. Check your signal and try again."}
          {!kept ? "" : update ? " Your unfinished vehicle isn’t saved: go back to it and save it as a draft first."
            : " Your unfinished vehicle is still open."}
        </Text>
        <Pressable onPress={update ? () => window.location.reload() : open} accessibilityRole="button"
          testID={update ? "screen-reload" : "screen-retry"}
          style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 10, backgroundColor: c.primary }}>
          <Text style={{ color: c.onPrimary, fontSize: 16, fontWeight: "600" }}>{update ? "Reload" : "Try again"}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}
