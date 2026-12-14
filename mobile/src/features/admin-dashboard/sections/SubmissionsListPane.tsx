import { carName } from "@/src/utils/carName";
import { Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import Car from "lucide-react-native/icons/car";
import EyeOff from "lucide-react-native/icons/eye-off";
import Search from "lucide-react-native/icons/search";
import { type Bucket } from "@/src/features/admin-dashboard/types";
import { _resolveSubMmCode } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { Badge, ICON_STROKE, Tabs, formatRand, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { waited } from "@/src/features/admin-overview/tasks";
import { endScroll } from "@/src/redesign/ScrollRegion";

const EMPTY: Record<Bucket, string> = {
  incoming: "Nothing is waiting for a price.",
  priced: "Nothing priced in the last 30 days.",
  archived: "The archive is empty. Submissions move here 30 days after they arrive.",
};

/** Left pane: search, the three buckets as tabs, and the list of submissions. */
export function SubmissionsListPane({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { loading, setSelectedId, width, search, setSearch, bucket, counts, setBucket, filtered, selectedId } = screen;
  const nowMs = useNow();
  return (
    <View
      style={{
        width: Math.max(320, Math.min(400, width * 0.26)),
        borderRightWidth: 1,
        borderRightColor: c.border,
        backgroundColor: c.paper,
      }}
    >
      <View style={{ paddingHorizontal: 20, paddingTop: 24, gap: 14 }}>
        <Text
          accessibilityRole="header"
          style={{ color: c.text, fontSize: 24, fontWeight: "700", letterSpacing: -0.3 }}
        >
          Submissions
        </Text>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            height: 38,
            paddingHorizontal: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.borderLight,
            backgroundColor: c.inputBg,
          }}
        >
          <Search size={16} strokeWidth={ICON_STROKE} color={c.textSecondary} />
          <TextInput
            testID="admin-search-input"
            accessibilityLabel="Search submissions"
            style={{ flex: 1, color: c.text, fontSize: 14, outlineStyle: "none" } as never}
            value={search}
            onChangeText={setSearch}
            placeholder="Search by reference, car or dealer"
            placeholderTextColor={c.textDisabled}
          />
        </View>
        <Tabs
          label="Submission status"
          value={bucket}
          onChange={setBucket}
          options={(["incoming", "priced", "archived"] as Bucket[]).map((b) => ({
            value: b,
            label: b === "incoming" ? "Waiting" : b === "priced" ? "Priced" : "Archived",
            count: counts[b] || 0,
            testID: `admin-filter-${b}`,
          }))}
        />
      </View>

      {loading ? (
        <TradeAppLoading style={{ marginTop: 40 }} color={c.textSecondary} />
      ) : screen.listError ? (
        <Pressable accessibilityRole="button" onPress={screen.loadList}>
          <Text style={{ color: c.text, padding: 20 }}>Couldn’t load submissions. Retry</Text>
        </Pressable>
      ) : filtered.length === 0 && !screen.pages.more ? (
        <Text style={{ color: c.textSecondary, fontSize: 14, lineHeight: 20, padding: 20 }}>
          {search ? "No submissions match “" + search + "”." : EMPTY[bucket]}
        </Text>
      ) : (
        <ScrollView {...endScroll(screen.pages.onEnd)} style={{ marginTop: -16 }}>
          {filtered.map((s) => {
            const active = s.id === selectedId;
            const car = carName(s.year, s.make_name, s.model_name) || "Vehicle details missing";
            const mm = _resolveSubMmCode(s);
            const sub = [
              s.derivative_name,
              typeof s.mileage === "number" ? s.mileage.toLocaleString("en-ZA") + " km" : null,
              mm ? "M&M " + mm : null,
            ]
              .filter(Boolean)
              .join(", ");
            const dealer = [s.dealer_name, s.company_name].filter(Boolean).join(", ");
            const wait = waited(s.submitted_at || s.created_at, nowMs);
            return (
              <Pressable
                key={s.id}
                testID={`admin-row-${s.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setSelectedId(s.id)}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [
                  {
                    flexDirection: "row",
                    gap: 12,
                    paddingHorizontal: 20,
                    paddingVertical: 14,
                    borderBottomWidth: 1,
                    borderBottomColor: c.border,
                  },
                  hovered && { backgroundColor: c.card },
                  active && { backgroundColor: c.cardElev },
                ]}
              >
                {active ? (
                  <View
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 10,
                      bottom: 10,
                      width: 3,
                      borderRadius: 2,
                      backgroundColor: c.text,
                    }}
                  />
                ) : null}
                <View
                  style={{
                    width: 64,
                    height: 48,
                    borderRadius: 6,
                    overflow: "hidden",
                    backgroundColor: c.card,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {s.front_photo ? (
                    <Image source={{ uri: s.front_photo }} style={{ width: 64, height: 48 }} resizeMode="cover" />
                  ) : (
                    <Car size={20} strokeWidth={ICON_STROKE} color={c.textDisabled} />
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text numberOfLines={1} style={{ flex: 1, color: c.text, fontSize: 14, fontWeight: "600" }}>
                      {car}
                    </Text>
                    <Text style={{ color: c.textSecondary, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                      {s.reference}
                    </Text>
                  </View>
                  {sub ? (
                    <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13 }}>
                      {sub}
                    </Text>
                  ) : null}
                  <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13 }}>
                    {dealer || "Dealer not recorded"}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                    {s.status === "priced" && s.price != null ? (
                      <Badge label={"Priced " + formatRand(s.price)} tone="ok" />
                    ) : s.status === "declined" ? (
                      <Badge label="No offer" tone="danger" />
                    ) : (
                      <Badge label={wait ? "Waiting " + wait : "Waiting"} tone="warn" />
                    )}
                    {s.unseen ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 999,
                          backgroundColor: c.dangerBg,
                        }}
                      >
                        <EyeOff size={12} strokeWidth={2} color={c.danger} />
                        <Text style={{ color: c.danger, fontSize: 12, fontWeight: "600" }}>Not seen in person</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </Pressable>
            );
          })}
          {screen.pages.more ? <Pressable accessibilityRole="button" onPress={screen.pages.more} testID="admin-queue-more">
            <Text style={{ color: c.text, padding: 20 }}>{screen.pages.moreLabel}</Text>
          </Pressable> : null}
        </ScrollView>
      )}
    </View>
  );
}
