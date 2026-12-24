import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, FlatList, RefreshControl, ScrollView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Grid or list toggle and the submissions list (phone and narrow web). */
export function SubmissionsListView({ view }: { view: DashboardScreenVM }) {
  const {
    width,
    styles,
    colors,
    visibleItems,
    canUseGrid,
    setViewModePersist,
    viewMode,
    effectiveGridColumns,
    setGridColumnsPersist,
    tabBarHeight,
    refreshing,
    onRefresh,
    renderGridCard,
    renderItem,
  } = view;
  return (
    <>
          {/* View-toggle toolbar — only shown when a grid mode is
              actually usable at the current viewport (web + wide
              enough). Lets the user switch between the row list and a
              WeBuyCars-style grid, and pick 3 or 6 columns in grid
              mode. Preferences are persisted per browser via
              AsyncStorage. */}
          {canUseGrid ? (
            <View style={styles.viewToolbar} testID="submissions-view-toolbar">
              <View style={[styles.viewToggle, { borderColor: colors.border }]}>
                <TouchableOpacity
                  testID="view-toggle-list"
                  onPress={() => setViewModePersist("list")}
                  activeOpacity={0.85}
                  style={[
                    styles.viewToggleBtn,
                    viewMode === "list" && { backgroundColor: colors.primary + "22" },
                  ]}
                >
                  <Ionicons
                    name="list"
                    size={16}
                    color={viewMode === "list" ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.viewToggleText,
                      { color: viewMode === "list" ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    List
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="view-toggle-grid"
                  onPress={() => setViewModePersist("grid")}
                  activeOpacity={0.85}
                  style={[
                    styles.viewToggleBtn,
                    viewMode === "grid" && { backgroundColor: colors.primary + "22" },
                  ]}
                >
                  <Ionicons
                    name="grid"
                    size={16}
                    color={viewMode === "grid" ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.viewToggleText,
                      { color: viewMode === "grid" ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    Grid
                  </Text>
                </TouchableOpacity>
              </View>

              {viewMode === "grid" ? (
                <View style={[styles.viewToggle, { borderColor: colors.border }]}>
                  {([3, 6] as const).map((n) => {
                    // 6-column mode needs at least 1280px of viewport to
                    // avoid cards becoming too skinny — greyed out on
                    // narrower windows so the intent is obvious. 1280
                    // lets MacBook Air 13" (~1440px) use 6 cols.
                    const disabled = n === 6 && width < 1280;
                    const active = effectiveGridColumns === n;
                    return (
                      <TouchableOpacity
                        key={n}
                        testID={`grid-cols-${n}`}
                        onPress={() => !disabled && setGridColumnsPersist(n)}
                        activeOpacity={disabled ? 1 : 0.85}
                        style={[
                          styles.viewToggleBtn,
                          active && { backgroundColor: colors.primary + "22" },
                          disabled && { opacity: 0.4 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.viewToggleText,
                            {
                              color: active ? colors.primary : colors.textSecondary,
                              fontWeight: "800",
                            },
                          ]}
                        >
                          {n} cols
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}
            </View>
          ) : null}

          {viewMode === "grid" && canUseGrid ? (
            /* WeBuyCars-style grid — a plain ScrollView with flex-wrapping
               children. FlatList doesn't support arbitrary CSS-grid
               widths so we use a manual wrap layout matching the pattern
               used in the Give Cover screen. */
            <ScrollView
              testID="submissions-grid"
              contentContainerStyle={[
                styles.gridScroll,
                { paddingBottom: tabBarHeight + spacing.md },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
              }
            >
              <View style={styles.gridContainer}>
                {visibleItems.map((it) => renderGridCard(it))}
              </View>
            </ScrollView>
          ) : (
            <FlatList
              data={visibleItems}
              windowSize={5}
              keyExtractor={(i) => i.id}
              renderItem={renderItem}
              contentContainerStyle={[styles.list, { paddingBottom: tabBarHeight + spacing.md }]}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
            />
          )}
          </>
  );
}
