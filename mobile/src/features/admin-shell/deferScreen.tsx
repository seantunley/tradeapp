import React, { useEffect, useState, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useThemeColors } from "@/src/theme/ThemeContext";

/** Split optional web screens at their first render. Only module code can outlive a visit.
 * Keep the surrounding navigation usable if a deployment or a lost connection interrupts the import. */
export function deferScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;

  function request() {
    pending ??= load().then(component => {
      loaded = component;
      return component;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  return function DeferredScreen(props: P) {
    const colors = useThemeColors();
    const [Screen, setScreen] = useState(() => loaded);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (Screen) return;
      let active = true;
      void request().then(component => {
        if (active) setScreen(() => component);
      }, () => { if (active) setFailed(true); });
      return () => { active = false; };
    }, [Screen, attempt]);

    if (Screen) return <Screen {...props} />;
    return <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24, gap: 12 }}>
      {failed ? <>
        <Text accessibilityRole="alert" style={{ color: colors.text }}>Couldn’t open this screen. Check your connection.</Text>
        <Pressable accessibilityRole="button" onPress={() => { setFailed(false); setAttempt(n => n + 1); }}
          style={{ padding: 14 }}>
          <Text style={{ color: colors.primary, fontWeight: "600" }}>Try again</Text>
        </Pressable>
      </> : <TradeAppLoading size="large" accessibilityLabel="Loading screen" />}
    </View>;
  };
}
