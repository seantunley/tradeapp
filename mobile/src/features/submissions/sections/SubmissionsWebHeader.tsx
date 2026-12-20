import { queueCount, QUEUE_SCOPE } from "../queueCounts";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { type DealBucket } from "@/src/features/submissions/model";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";
import { sastLocaleString } from "@/src/utils/sast";

/** Header, tabs and deal filters (web). */
export function SubmissionsWebHeader({ view }: { view: DashboardScreenVM }) {
  const {
    isAdmin,
    items,
    router,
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
    drafts,
    setDraftsExpanded,
    draftsExpanded,
    setDrafts,
  } = view;
  return (
    <>
        <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.greeting}>{isAdmin ? "TradeAPP Admin" : "My Submissions"}</Text>
          <Text style={styles.subGreeting}>
            {isAdmin
              ? `${queueCount((counts.incoming ?? 0) + (counts.priced ?? 0), counts.partial)} active · ${queueCount(counts.archived, counts.partial)} archived${counts.partial ? `\n${QUEUE_SCOPE}` : ""}`
              : `${items.length} ${items.length === 1 ? "vehicle" : "vehicles"}`}
          </Text>
        </View>
        {!isAdmin ? (
          <TouchableOpacity
            testID="header-new-submission-button"
            style={styles.newBtn}
            onPress={() => router.push("/(app)/submit" as any)}
          >
            <Ionicons name="add" size={20} color={colors.onPrimary} />
            <Text style={styles.newBtnText}>New</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {isAdmin ? (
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
      ) : null}

      {/* Deal-outcome filter tiles — three equal-flex tiles that
          collectively silo every submission into Pending / Deal Done
          / No Deal. The old "All" bucket was retired in Feb 2027 per
          Dave's redesign; dealers now see Pending by default on
          every screen mount (not persisted across sessions). Counts
          reflect the currently-scoped baseItems so the numbers
          always add up to the dealer's total. */}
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
              label: "Deal Done",
              tint: colors.queuePositive,
            },
            {
              key: "no_deal",
              label: "No Deal",
              tint: colors.queueNegative,
            },
          ] as { key: DealBucket; label: string; tint: string }[]).map((c) => {
            const active = dealFilter === c.key;
            const n = queueCount(dealCounts[c.key] || 0, isAdmin && counts.partial);
            // Persistent accent colouring per Change 12. The border +
            // label + count badge always take the tile's intrinsic
            // tint; selection just intensifies the stroke and adds a
            // soft fill. Unselected tiles keep a muted border so
            // dealers can still read the colour code.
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

      {/* Drafts card — shown to dealers with in-progress submissions. Sits
          above both the empty-state and the list so it's always accessible. */}
      {!isAdmin && drafts.length > 0 ? (
        <View style={styles.draftsCardWrap}>
          <View style={styles.draftsCard} testID="drafts-card">
            <TouchableOpacity
              style={styles.draftsHeader}
              onPress={() => setDraftsExpanded((v) => !v)}
              testID="drafts-toggle"
              activeOpacity={0.75}
            >
              <View style={styles.draftsBadge}>
                <Ionicons name="document-outline" size={16} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.draftsTitle}>Drafts ({drafts.length})</Text>
                <Text style={styles.draftsSub}>
                  In-progress vehicle submissions
                </Text>
              </View>
              <Ionicons
                name={draftsExpanded ? "chevron-up" : "chevron-down"}
                size={18}
                color={colors.textSecondary}
              />
            </TouchableOpacity>

            {draftsExpanded ? (
              <View style={styles.draftsList}>
                {drafts.map((d) => (
                  <View key={d.id} style={styles.draftRow}>
                    <TouchableOpacity
                      style={{ flex: 1, paddingVertical: 4 }}
                      onPress={() => router.push(`/(app)/submit?draft=${d.id}` as any)}
                      testID={`resume-draft-${d.id}`}
                    >
                      <Text style={styles.draftLabel}>{d.label}</Text>
                      <Text style={styles.draftMeta}>
                        Updated {sastLocaleString(d.updated_at)}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.draftDeleteBtn}
                      testID={`delete-draft-${d.id}`}
                      onPress={async () => {
                        try {
                          await apiFetch(`/api/drafts/${d.id}`, { method: "DELETE" });
                          setDrafts((prev) => prev.filter((x) => x.id !== d.id));
                        } catch { /* silent-ok: apiFetch reports a failed request; the draft stays in the list, so the person sees it wasn't deleted */ }
                      }}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
        </>
  );
}
