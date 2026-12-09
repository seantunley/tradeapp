import React, { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { getActingDealership, setActingDealership, subscribeActingDealership } from "@/src/api";
import { useAuth, type User } from "@/src/context/AuthContext";
import { storage } from "@/src/utils/storage";
import { colors, radius, spacing } from "@/src/theme";

const KEY = "app.acting_dealership";

/** The dealership a group manager is working in: an id, "all", or null for everyone else. */
export function useActingDealership() {
  return useSyncExternalStore(subscribeActingDealership, getActingDealership, getActingDealership);
}

/** Restores a group manager's last choice (default: all of the group) and clears it for anyone else. */
export function useRestoreActing(user: User | null, enabled = true) {
  const group = user?.dealer_group;
  const key = JSON.stringify([user?.id ?? null, group?.id ?? null, (group?.dealerships ?? []).map((d) => d.id).sort()]);
  const [restored, setRestored] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    if (!group) {
      // Guard completion just like a stored group choice; no previous scope can escape.
      setActingDealership(null);
      void Promise.resolve().then(() => { if (live) setRestored(key); });
      return () => { live = false; };
    }
    const valid = new Set(["all", ...group.dealerships.map((d) => d.id)]);
    const apply = (saved: unknown) => {
      if (!live) return;
      setActingDealership(valid.has(String(saved)) ? String(saved) : "all");
      setRestored(key);
    };
    void storage.getItem(KEY, "all").then(apply, () => apply("all"));
    return () => { live = false; };
  }, [key, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return restored === key;
}

export function chooseDealership(id: string) {
  setActingDealership(id);
  storage.setItem(KEY, id);
}

/** A strip of chips for group managers: All, then each dealership. Renders nothing for other users. */
export function DealershipSwitcher({ restore = true }: { restore?: boolean } = {}) {
  const { user } = useAuth();
  useRestoreActing(user, restore);
  const acting = useActingDealership();
  const group = user?.dealer_group;
  if (!group) return null;
  const options = [{ id: "all", name: "All dealerships" }, ...group.dealerships];
  return (
    <View style={styles.bar} testID="dealership-switcher">
      <Text style={styles.label}>{group.name || "Your group"}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {options.map((o) => {
          const active = (acting || "all") === o.id;
          return (
            <Pressable
              key={o.id}
              testID={`dealership-chip-${o.id}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => chooseDealership(o.id)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{o.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.paper,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  label: { color: colors.textSecondary, fontSize: 12, fontWeight: "600" },
  row: { gap: spacing.xs, alignItems: "center" },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.text, fontSize: 13 },
  chipTextActive: { color: colors.onPrimary, fontWeight: "600" },
});

// While a group manager views all of the group, a new car must say which dealership it belongs to. Held outside React so choosing doesn't reload the submit form.
let submitFor: string | null = null;

/** Extra headers for creating a record: {} normally, the chosen dealership in "all" view, null if none chosen. */
export function dealershipForNewRecord(): Record<string, string> | null {
  if (getActingDealership() !== "all") return {};
  return submitFor ? { "X-Dealership-Id": submitFor } : null;
}

/** The dealership chosen in "all" view for the next new car (null until one is chosen). */
export const submitDealershipId = () => submitFor;

/** On the submit screen, in "all" view only: which of the group's dealerships this car is for. `onChoose` lets a
 * screen show that dealership's details (the redesigned Submit's Province, #239). */
export function SubmitDealershipPicker({ onChoose }: { onChoose?: (id: string) => void } = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const [chosen, setChosen] = React.useState<string | null>(submitFor);
  const group = user?.dealer_group;
  if (!group || acting !== "all") return null;
  return (
    <View style={[styles.bar, { flexWrap: "wrap" }]} testID="submit-dealership-picker">
      <Text style={styles.label}>This car is for</Text>
      {group.dealerships.map((d) => {
        const active = chosen === d.id;
        return (
          <Pressable
            key={d.id}
            testID={`submit-for-${d.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => {
              submitFor = d.id;
              setChosen(d.id);
              onChoose?.(d.id);
            }}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>{d.name}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
