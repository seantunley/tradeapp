import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, SectionList, RefreshControl, Switch } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { DealersVM } from "@/src/features/dealers/useDealers";

/** Dealers grouped by dealership, or the loading and empty states. */
export function DealerList({ view }: { view: DealersVM }) {
  const {
    styles,
    dealers,
    showArchived,
    colors,
    loading,
    groups,
    expandedGroups,
    renderItem,
    savingDealershipId,
    setExpandedGroups,
    setEditingDealership,
    setInvitingDealership,
    toggleDealershipActive,
    tabBarHeight,
    refreshing,
    setRefreshing,
    load,
  } = view;
  return (
    <>
      {loading ? (
        <View style={styles.center}>
          <TradeAppLoading color={colors.primary} />
        </View>
      ) : dealers.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="people-outline" size={64} color={colors.textDisabled} />
          <Text style={styles.emptyTitle}>
            {showArchived ? "No archived dealers" : "No dealers yet"}
          </Text>
          <Text style={styles.emptyText}>
            {showArchived
              ? "Nothing archived. All your dealers are active."
              : "Dealers will appear here once they register"}
          </Text>
        </View>
      ) : (
        <SectionList
          sections={groups.map((g) => ({
            key: g.dealership_id,
            title: g.dealership_name,
            // Only expose users when the group is expanded — the header
            // itself is always rendered.
            data: expandedGroups[g.dealership_id] ? g.users : [],
            group: g,
          }))}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          renderSectionHeader={({ section }) => {
            const g = (section as any).group as (typeof groups)[number];
            const isSolo = g.dealership_id.startsWith("solo:");
            const activeUsers = g.users.filter((u) => !u.archived_at).length;
            const disabled = isSolo || savingDealershipId === g.dealership_id;
            const isExpanded = !!expandedGroups[g.dealership_id];
            return (
              <View style={styles.groupHeader} testID={`group-${g.dealership_id}`}>
                {/* LEFT: chevron + title — this is the toggle target. Only
                    this region flips the expanded state so the ACTIVE/DISABLED
                    switch and Add-User button don't inadvertently expand the
                    group (react-native-web doesn't stop propagation from a
                    child Switch, unlike native). */}
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setExpandedGroups((e) => ({ ...e, [g.dealership_id]: !e[g.dealership_id] }))}
                  style={styles.groupHeaderToggle}
                  testID={`group-toggle-open-${g.dealership_id}`}
                >
                  <Ionicons
                    name={isExpanded ? "chevron-down" : "chevron-forward"}
                    size={18}
                    color={colors.textSecondary}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.groupName}>{g.dealership_name}</Text>
                    <Text style={styles.groupSub}>
                      {g.users.length} user{g.users.length === 1 ? "" : "s"}
                      {activeUsers !== g.users.length ? ` · ${activeUsers} active` : ""}
                      {isSolo ? " · legacy" : ""}
                    </Text>
                  </View>
                </TouchableOpacity>
                <View style={styles.groupToggleWrap}>
                  {!isSolo ? (
                    <TouchableOpacity
                      testID={`group-edit-details-${g.dealership_id}`}
                      onPress={() => setEditingDealership({ id: g.dealership_id, name: g.dealership_name })}
                      style={styles.groupAddBtn}
                      accessibilityLabel="Edit dealership details"
                    >
                      <Ionicons name="create-outline" size={16} color={colors.text} />
                    </TouchableOpacity>
                  ) : null}
                  {!isSolo ? (
                    <TouchableOpacity
                      testID={`group-add-user-${g.dealership_id}`}
                      onPress={() => setInvitingDealership({ id: g.dealership_id, name: g.dealership_name })}
                      style={styles.groupAddBtn}
                     accessibilityRole="button" accessibilityLabel="Person add">
                      <Ionicons name="person-add-outline" size={16} color={colors.text} />
                    </TouchableOpacity>
                  ) : null}
                  <Text style={[styles.groupToggleLabel, !g.dealership_active && styles.groupToggleLabelOff]}>
                    {g.dealership_active ? "Active" : "Disabled"}
                  </Text>
                  <Switch
                    testID={`group-toggle-${g.dealership_id}`}
                    value={g.dealership_active}
                    onValueChange={() => toggleDealershipActive(g.dealership_id, g.dealership_active)}
                    disabled={disabled}
                    trackColor={{ true: colors.primary, false: colors.border }}
                    thumbColor="#fff"
                  />
                </View>
              </View>
            );
          }}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={[styles.list, { paddingBottom: tabBarHeight + spacing.md }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load(showArchived);
              }}
              tintColor={colors.primary}
            />
          }
        />
      )}
    </>
  );
}
