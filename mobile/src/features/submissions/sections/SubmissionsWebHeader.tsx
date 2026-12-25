import { queueCount, QUEUE_SCOPE } from "../queueCounts";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { type DealBucket } from "@/src/features/submissions/model";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Header, tabs and deal filters (web). */
export function SubmissionsWebHeader({ view }: { view: DashboardScreenVM }) {
  const {
    loading,
    bucket,
    styles,
    counts,
    setBucket,
    baseItems,
    dealFilter,
    dealCounts,
    setDealFilter,
    colors,
  } = view;
  return (
    <>
        <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.greeting}>TradeApp Admin</Text>
          <Text style={styles.subGreeting}>
            {`${queueCount((counts.incoming ?? 0) + (counts.priced ?? 0), counts.partial)} active · ${queueCount(counts.archived, counts.partial)} archived${counts.partial ? `\n${QUEUE_SCOPE}` : ""}`}
          </Text>
        </View>
      </View>

        <View style={styles.silosRow}>
          {(["incoming", "priced"] as const).map((b) => {
            const active = bucket === b;
            const label = b === "incoming" ? "Incoming" : "Priced";
            const n = queueCount(counts[b] || 0, counts.partial);
            return (
              <TouchableOpacity
                key={b}
                testID={`silo-${b}`}
                onPress={() => setBucket(b)}
                style={[styles.silo, active && styles.siloActive]}
                activeOpacity={0.85}
              >
                <Text style={[styles.siloLabel, active && styles.siloLabelActive]}>{label}</Text>
                <View style={[styles.siloBadge, active && styles.siloBadgeActive]}>
                  <Text style={[styles.siloBadgeText, active && styles.siloBadgeTextActive]}>{n}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

      {/* Deal-outcome filter tiles — three equal-flex tiles that
          collectively silo every submission into Pending / Deal done
          / No deal. The old "All" bucket was retired in Feb 2027 per
          Dave's redesign; Pending is chosen by default on
          every screen mount (not persisted across sessions). Counts
          reflect the currently-scoped baseItems so the numbers
          always add up to the stage's total. */}
      {!loading && baseItems.length > 0 ? (
        <View style={styles.dealFilterRow} testID="deal-filter-row">
          {([
            {
              key: "pending",
              label: "Pending",
              // Monochrome / neutral — tiles 1 of 3. The accent is the
              // theme's text colour so it reads white on dark theme,
              // black on light theme, without flagging anything as a
              // positive or negative outcome.
              tint: colors.text,
            },
            {
              key: "deal_done",
              label: "Deal done",
              tint: colors.queuePositive,
            },
            {
              key: "no_deal",
              label: "No deal",
              tint: colors.queueNegative,
            },
          ] as { key: DealBucket; label: string; tint: string }[]).map((c) => {
            const active = dealFilter === c.key;
            const n = queueCount(dealCounts[c.key] || 0, counts.partial);
            // Persistent accent colouring per Change 12. The border +
            // label + count badge always take the tile's intrinsic
            // tint; selection just intensifies the stroke and adds a
            // soft fill. Unselected tiles keep a muted border so
            // the colour code still reads.
            const borderColor = active ? c.tint : c.tint + "99";
            const textColor = c.tint;
            const borderWidth = active ? 2.5 : 1.5;
            const fillColor = active ? c.tint + "26" : "transparent";
            const countBg = c.tint + (active ? "18" : "12");
            return (
              <TouchableOpacity
                key={c.key}
                testID={`deal-filter-${c.key}`}
                onPress={() => setDealFilter(c.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.filterTile,
                  {
                    borderColor,
                    borderWidth,
                    backgroundColor: active ? fillColor : colors.card,
                  },
                ]}
                activeOpacity={0.85}
              >
                <Text
                  style={[styles.filterTileLabel, { color: textColor }]}
                  numberOfLines={1}
                >
                  {c.label}
                </Text>
                <View style={[styles.filterTileCount, { backgroundColor: countBg }]}>
                  <Text style={[styles.filterTileCountTxt, { color: textColor }]}>
                    {n}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

        </>
  );
}
