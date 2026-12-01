import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, ScrollView, Image, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type Bucket } from "@/src/features/admin-dashboard/types";
import { _resolveSubMmCode } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Left pane: filters and the list of submissions. */
export function SubmissionsListPane({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    loading,
    setSelectedId,
    width,
    search,
    setSearch,
    bucket,
    counts,
    setBucket,
    filtered,
    selectedId,
  } = screen;
  return (
    <View style={[styles.leftPane, { width: Math.max(360, Math.min(480, width * 0.32)) }]}>
          <View style={styles.filterRow}>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={14} color={colors.textSecondary} />
              <TextInput
                testID="admin-search-input"
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search ref / make / dealer..."
                placeholderTextColor={colors.textDisabled}
              />
            </View>
          </View>
          <View style={styles.chipsRow}>
            {(["incoming", "priced", "archived"] as Bucket[]).map((b) => {
              const active = bucket === b;
              const label = b === "incoming" ? "Incoming" : b === "priced" ? "Priced" : "Archived";
              const n = counts[b] || 0;
              return (
                <TouchableOpacity
                  key={b}
                  testID={`admin-filter-${b}`}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setBucket(b)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {label.toUpperCase()}
                  </Text>
                  <View style={[styles.chipBadge, active && styles.chipBadgeActive]}>
                    <Text style={[styles.chipBadgeText, active && styles.chipBadgeTextActive]}>
                      {n}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {loading ? (
            <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} />
          ) : filtered.length === 0 ? (
            <Text style={styles.emptyList}>
              {bucket === "archived"
                ? "Archive is empty — vehicles submitted over 30 days ago will land here"
                : bucket === "priced"
                ? "Nothing priced in the last 30 days"
                : "No incoming submissions"}
            </Text>
          ) : (
            <ScrollView>
              {filtered.map((s) => {
                const active = s.id === selectedId;
                return (
                  <TouchableOpacity
                    key={s.id}
                    testID={`admin-row-${s.id}`}
                    style={[styles.row, active && styles.rowActive]}
                    onPress={() => setSelectedId(s.id)}
                  >
                    <View style={styles.rowBody}>
                      {/* Front photo thumbnail on the left for quick visual identification. */}
                      <View style={styles.rowThumb}>
                        {s.front_photo ? (
                          <Image source={{ uri: s.front_photo }} style={styles.rowThumbImg} resizeMode="cover" />
                        ) : (
                          <Ionicons name="car-outline" size={22} color={colors.textDisabled} />
                        )}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.rowHeader}>
                          <Text style={styles.rowRef}>{s.reference ?? "—"}</Text>
                          <View
                            style={[
                              styles.rowBadge,
                              {
                                backgroundColor:
                                  s.status === "priced"
                                    ? colors.success + "22"
                                    : s.status === "declined"
                                    ? colors.danger + "22"
                                    : colors.warning + "22",
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.rowBadgeText,
                                {
                                  color:
                                    s.status === "priced"
                                      ? colors.success
                                      : s.status === "declined"
                                      ? colors.danger
                                      : colors.warning,
                                },
                              ]}
                            >
                              {s.status === "declined" ? "NO OFFER" : s.status.toUpperCase()}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.rowTitle} numberOfLines={2}>
                          {s.year} {s.make_name} {s.derivative_name || s.model_name}
                          {(() => {
                            const mm = _resolveSubMmCode(s);
                            return mm ? `  ·  MM ${mm}` : "";
                          })()}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {s.mileage.toLocaleString()} km · {s.colour}
                        </Text>
                        <Text style={styles.rowDealer} numberOfLines={1}>
                          {s.dealer_name} — {s.company_name}
                        </Text>
                        {s.unseen ? (
                          <View style={styles.rowUnseenPill}>
                            <Ionicons name="eye-off" size={10} color={colors.danger} />
                            <Text style={styles.rowUnseenPillText}>UNSEEN · SUBJECT TO VIEW</Text>
                          </View>
                        ) : null}
                        {s.price !== null && s.price !== undefined ? (
                          <Text style={styles.rowPrice}>R {s.price.toLocaleString()}</Text>
                        ) : null}
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>
  );
}
