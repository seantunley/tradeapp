// -----------------------------------------------------------------------------
// NotificationPreferencesSection — per-type push notification toggles.
//
// Fetches the current preference catalog from `/api/notifications/preferences`
// on mount, renders one toggle row per key, and PUTs the updated map back
// on every change. Failure to persist re-throws so the caller sees the
// toast; local state is optimistically updated for snappy UX.
// -----------------------------------------------------------------------------
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { View, Text, StyleSheet, Switch, Platform, Linking } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { toast } from "@/src/components/feedback/toast";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import * as Notifications from "expo-notifications";
import { spacing, radius, fonts } from "@/src/theme";
import { apiFetch } from "@/src/api";
import type { Palette } from "@/src/theme/ThemeContext";
import { turnOnPush } from "@/src/pwa/useDevicePush";
import { webPushState, type WebPushState } from "@/src/pwa/webPush";
import { isIos } from "@/src/pwa/pwa";
import { reportCaught } from "@/src/utils/reportError";
import { registerForPush } from "@/src/context/AuthContext";
import { onAppVisible } from "@/src/utils/appVisible";

/** What each web push state tells the user on this browser (#178). "default" is a button, "on" says nothing. */
const WEB_NOTE: Partial<Record<WebPushState, string>> = {
  unsupported: "This browser can't receive notifications from TradeApp.",
  "off-on-server": "Notifications to browsers aren't switched on for TradeApp yet.",
  denied: "Notifications are blocked for this site. Allow them in the browser's site settings, then come back.",
};

type CatalogEntry = { label: string; description: string; roles?: string[] };
type Catalog = Record<string, CatalogEntry>;
type Preferences = Record<string, boolean>;

export type NotificationPreferencesSectionProps = {
  colors: Palette;
};

export default function NotificationPreferencesSection({ colors }: NotificationPreferencesSectionProps) {
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [saving, setSaving] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Catalog>({});
  const [prefs, setPrefs] = useState<Preferences>({});
  const [permStatus, setPermStatus] = useState<"granted" | "denied" | "undetermined" | "web">("undetermined");
  const [webState, setWebState] = useState<WebPushState | null>(null);
  useEffect(() => {
    if (Platform.OS === "web") webPushState().then(setWebState);
  }, []);
  const turnOnWeb = async () => { const next = await turnOnPush(); if (next) setWebState(next); };

  const permRequest = useCallback(async () => {
    if (Platform.OS === "web") return "web" as const;
    try {
      return (await Notifications.getPermissionsAsync()).status as "granted" | "denied" | "undetermined";
    } catch {
      return null; // non-fatal
    }
  }, []);
  const applyPerm = useCallback((s: "granted" | "denied" | "undetermined" | "web" | null) => { if (s) setPermStatus(s); }, []);
  useLoadOnOpen(permRequest, { apply: applyPerm });

  const request = useCallback(() => apiFetch("/api/notifications/preferences"), []);
  const apply = useCallback((r: any) => {
    setCatalog(r.catalog || {});
    setPrefs(r.preferences || {});
  }, []);
  const fail = useCallback((e: any) => toast.error("Couldn't load notification settings", e), []);
  const loading = useLoadOnOpen(request, { apply, fail });

  const setPref = async (key: string, next: boolean) => {
    const prev = prefs;
    // Optimistic update
    const optimistic = { ...prev, [key]: next };
    setPrefs(optimistic);
    setSaving(key);
    try {
      await apiFetch("/api/notifications/preferences", {
        method: "PUT",
        body: JSON.stringify({ preferences: optimistic }),
      });
    } catch (e: any) {
      // Rollback on failure
      setPrefs(prev);
      toast.error("Couldn't change the notification setting", e);
    } finally {
      setSaving(null);
    }
  };

  const requestPerm = async () => {
    try {
      const res = await Notifications.requestPermissionsAsync();
      setPermStatus(res.status as any);
      if (res.status === "granted") await registerForPush();
      // If the OS refuses to prompt again, deep-link to Settings. Back from there with notifications allowed, this
      // phone is registered too.
      else if (res.canAskAgain === false) {
        const stop = onAppVisible(() => {
          stop();
          void permRequest().then((s) => { applyPerm(s); if (s === "granted") void registerForPush(); });
        });
        Linking.openSettings().catch(reportCaught("open the phone's settings"));
      }
    } catch (caught) { reportCaught("ask for push permission")(caught); }
  };

  const catalogKeys = Object.keys(catalog);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>Notifications</Text>
      <Text style={styles.sectionSub}>
        Pick which notifications you get. They come to the phone app, and to a browser once you turn them on there.
      </Text>

      {/* Permission banner — surfaces when the OS-level permission is
          missing so the toggles below don't appear to "do nothing". */}
      {permStatus === "denied" ? (
        <TouchableOpacity style={styles.permBanner} onPress={requestPerm} testID="push-perm-banner">
          <Ionicons name="notifications-off-outline" size={16} color={colors.warning} />
          <View style={{ flex: 1 }}>
            <Text style={styles.permBannerTitle}>Push access is blocked</Text>
            <Text style={styles.permBannerSub}>Tap to open Settings and re-enable notifications.</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
        </TouchableOpacity>
      ) : permStatus === "undetermined" ? (
        <TouchableOpacity style={styles.permBanner} onPress={requestPerm} testID="push-perm-banner">
          <Ionicons name="notifications-outline" size={16} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.permBannerTitle}>Enable push access</Text>
            <Text style={styles.permBannerSub}>Tap to allow notifications on this device.</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
        </TouchableOpacity>
      ) : permStatus === "web" && (webState === "default" || webState === "off") ? (
        <TouchableOpacity style={styles.permBanner} onPress={turnOnWeb} testID="web-push-on" accessibilityRole="button">
          <Ionicons name="notifications-outline" size={16} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.permBannerTitle}>Turn on notifications in this browser</Text>
            <Text style={styles.permBannerSub}>Only for you, while you&apos;re signed in here. Your browser will ask first.</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
        </TouchableOpacity>
      ) : permStatus === "web" && webState && WEB_NOTE[webState] ? (
        <View style={[styles.permBanner, { borderColor: colors.border }]} testID="web-push-note">
          <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
          <Text style={[styles.permBannerSub, { flex: 1 }]}>
            {webState === "unsupported" && isIos()
              ? "On iPhone and iPad, add TradeApp to your Home Screen first (Share, then Add to Home Screen), then turn notifications on from there."
              : WEB_NOTE[webState]}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.loadingBox}>
          <TradeAppLoading color={colors.textSecondary} size="small" />
        </View>
      ) : catalogKeys.length === 0 ? (
        <Text style={styles.emptyText}>No notification categories available yet.</Text>
      ) : (
        catalogKeys.map((key, idx) => {
          const entry = catalog[key];
          const enabled = prefs[key] !== false; // default ON
          const busy = saving === key;
          return (
            <View
              key={key}
              style={[styles.row, idx === catalogKeys.length - 1 && { borderBottomWidth: 0 }]}
              testID={`notif-pref-row-${key}`}
            >
              <View style={{ flex: 1, minWidth: 0, marginRight: spacing.md }}>
                <Text style={styles.rowLabel}>{entry.label}</Text>
                <Text style={styles.rowSub}>{entry.description}</Text>
              </View>
              {busy ? (
                <TradeAppLoading color={colors.primary} size="small" />
              ) : (
                <Switch
                  testID={`notif-pref-switch-${key}`}
                  value={enabled}
                  onValueChange={(v) => setPref(key, v)}
                  disabled={Platform.OS === "web" && webState !== "on"}
                  trackColor={{ false: colors.border, true: colors.primary }}
                  thumbColor="#fff"
                />
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

function makeStyles(colors: Palette) {
  return StyleSheet.create({
    section: {
      backgroundColor: colors.card,
      borderRadius: radius.lg,
      padding: spacing.lg,
      marginBottom: spacing.md,
      borderWidth: 1,
      borderColor: colors.border,
    },
    sectionTitle: {
      color: colors.text,
      fontSize: 16,
      fontWeight: "700" as const,
      fontFamily: fonts.heading,
      marginBottom: 4,
    },
    sectionSub: {
      color: colors.textSecondary,
      fontSize: 13,
      lineHeight: 18,
      marginBottom: spacing.md,
    },
    permBanner: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: spacing.sm,
      backgroundColor: colors.bg,
      borderWidth: 1,
      borderColor: colors.warning + "55",
      borderRadius: radius.md,
      padding: spacing.sm,
      marginBottom: spacing.md,
    },
    permBannerTitle: {
      color: colors.text,
      fontSize: 13,
      fontWeight: "700" as const,
    },
    permBannerSub: {
      color: colors.textSecondary,
      fontSize: 12,
      lineHeight: 16,
    },
    loadingBox: {
      paddingVertical: spacing.lg,
      alignItems: "center" as const,
    },
    emptyText: {
      color: colors.textSecondary,
      fontSize: 13,
      paddingVertical: spacing.md,
    },
    row: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    rowLabel: {
      color: colors.text,
      fontSize: 14,
      fontWeight: "600" as const,
      marginBottom: 2,
    },
    rowSub: {
      color: colors.textSecondary,
      fontSize: 12,
      lineHeight: 16,
    },
  });
}
