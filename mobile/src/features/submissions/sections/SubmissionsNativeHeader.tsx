import { queueCount, QUEUE_SCOPE } from "../queueCounts";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type DealBucket } from "@/src/features/submissions/model";
import { v2Styles } from "@/src/features/submissions/styles";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Header and tabs (phone app). */
export function SubmissionsNativeHeader({ view }: { view: DashboardScreenVM }) {
  const {
    isAdmin,
    items,
    router,
    loading,
    bucket,
    counts,
    setBucket,
    baseItems,
    dealFilter,
    dealCounts,
    setDealFilter,
  } = view;
  return (
    <>
          {/* Feb 2026 native-only header: tight single row + slim flat tabs */}
          <View style={v2Styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={v2Styles.headerTitle}>{isAdmin ? "TradeAPP Admin" : "My Submissions"}</Text>
              <Text style={v2Styles.headerSub}>
                {isAdmin
                  ? `${queueCount((counts.incoming ?? 0) + (counts.priced ?? 0), counts.partial)} active · ${queueCount(counts.archived, counts.partial)} archived${counts.partial ? `\n${QUEUE_SCOPE}` : ""}`
                  : `${items.length} ${items.length === 1 ? "vehicle" : "vehicles"}`}
              </Text>
            </View>
            {!isAdmin ? (
              <TouchableOpacity
                testID="header-new-submission-button"
                style={v2Styles.newBtn}
                onPress={() => router.push("/(app)/submit" as any)}
              >
                <Ionicons name="add" size={16} color="#111111" />
                <Text style={v2Styles.newBtnTxt}>New</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {isAdmin ? (
            <View style={v2Styles.tabsRow}>
              {(["incoming", "priced"] as const).map((b) => {
                const active = bucket === b;
                const label = b === "incoming" ? "Incoming" : "Priced";
                const n = queueCount(counts[b] || 0, counts.partial);
                return (
                  <TouchableOpacity
                    key={b}
                    testID={`silo-${b}`}
                    onPress={() => setBucket(b)}
                    style={v2Styles.tab}
                    activeOpacity={0.85}
                  >
                    <View style={v2Styles.tabInner}>
                      <Text style={[v2Styles.tabLabel, active && v2Styles.tabLabelActive]}>{label}</Text>
                      <View style={v2Styles.tabBadgeNeutral}>
                        <Text style={v2Styles.tabBadgeNeutralTxt}>{n}</Text>
                      </View>
                    </View>
                    {active ? <View style={v2Styles.tabUnderline} /> : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
          {!loading && baseItems.length > 0 ? (
            <View style={v2Styles.tabsRow} testID="deal-filter-row">
              {([
                { key: "pending", label: "Pending", tone: "neutral" as const },
                { key: "deal_done", label: "Deal Done", tone: "done" as const },
                { key: "no_deal", label: "No Deal", tone: "no" as const },
              ]).map((c) => {
                const active = dealFilter === c.key;
                const n = queueCount(dealCounts[c.key as DealBucket] || 0, isAdmin && counts.partial);
                const badgeStyle =
                  c.tone === "done" ? v2Styles.tabBadgeDone :
                  c.tone === "no"   ? v2Styles.tabBadgeNo   :
                                      v2Styles.tabBadgeNeutral;
                const badgeTxt =
                  c.tone === "done" ? v2Styles.tabBadgeDoneTxt :
                  c.tone === "no"   ? v2Styles.tabBadgeNoTxt   :
                                      v2Styles.tabBadgeNeutralTxt;
                return (
                  <TouchableOpacity
                    key={c.key}
                    testID={`deal-filter-${c.key}`}
                    onPress={() => setDealFilter(c.key as DealBucket)}
                    style={v2Styles.tab}
                    activeOpacity={0.85}
                  >
                    <View style={v2Styles.tabInner}>
                      <Text style={[v2Styles.tabLabel, active && v2Styles.tabLabelActive]}>{c.label}</Text>
                      <View style={badgeStyle}>
                        <Text style={badgeTxt}>{n}</Text>
                      </View>
                    </View>
                    {active ? <View style={v2Styles.tabUnderline} /> : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
        </>
  );
}
