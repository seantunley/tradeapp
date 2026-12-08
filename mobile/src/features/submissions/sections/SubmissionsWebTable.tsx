import { modelLabel } from "@/src/utils/carName";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image, ScrollView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { DONE_DEAL_GREEN, resolveSubMmCode, computeDealBucket, fmtKm, fmtMoneyZar } from "@/src/features/submissions/model";
import type { TableSortKey } from "@/src/features/submissions/deskTypes";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Sortable submissions table (wide web). */
export function SubmissionsWebTable({ view }: { view: DashboardScreenVM }) {
  const {
    isAdmin,
    router,
    bucket,
    styles,
    colors,
    tableSortKey,
    tableSortDir,
    toggleTableSort,
    sortedTableItems,
  } = view;
  return (
    <ScrollView
              testID="submissions-web-table-scroll"
              contentContainerStyle={styles.webTableScroll}
            >
              <View
                style={styles.webTableWrap}
                testID="submissions-web-table"
              >
                {/* Header row with sort toggles */}
                <View style={styles.webTableHeadRow}>
                  <View style={styles.webTableThumbCol} />
                  {(
                    [
                      { k: "title", label: "Vehicle", flex: 3 },
                      { k: "mileage", label: "Mileage", width: 120, numeric: true },
                      { k: "status", label: "Status", width: 120 },
                      { k: "offer", label: isAdmin ? "Dealer Offer" : "My Offer", width: 140, numeric: true },
                      { k: "submitted", label: "Submitted", width: 110 },
                    ] as Array<{
                      k: TableSortKey;
                      label: string;
                      flex?: number;
                      width?: number;
                      numeric?: boolean;
                    }>
                  ).map((col) => {
                    const active = tableSortKey === col.k;
                    const dirIcon =
                      !active ? "swap-vertical" :
                      tableSortDir === "asc" ? "caret-up" : "caret-down";
                    return (
                      <TouchableOpacity
                        key={col.k}
                        testID={`submissions-web-table-sort-${col.k}`}
                        onPress={() => toggleTableSort(col.k)}
                        activeOpacity={0.75}
                        style={[
                          styles.webTableHeadCell,
                          col.flex ? { flex: col.flex } : null,
                          col.width ? { width: col.width } : null,
                          col.numeric && { justifyContent: "flex-end" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.webTableHeadTxt,
                            active && { color: colors.text },
                          ]}
                        >
                          {col.label}
                        </Text>
                        <Ionicons
                          name={dirIcon as any}
                          size={12}
                          color={active ? colors.text : colors.textDisabled}
                        />
                      </TouchableOpacity>
                    );
                  })}
                  <View style={styles.webTableCaretCol} />
                </View>

                {/* Body rows */}
                {sortedTableItems.map((item) => {
                  const bucket = computeDealBucket(item);
                  const statusTxt =
                    bucket === "deal_done"
                      ? "Deal done"
                      : bucket === "no_deal"
                        ? "No deal"
                        : "Pending";
                  const statusColor =
                    bucket === "deal_done"
                      ? DONE_DEAL_GREEN
                      : bucket === "no_deal"
                        ? "#EF4444"
                        : colors.textSecondary;
                  const submittedShort =
                    item?.created_at
                      ? (() => {
                          try {
                            return new Date(
                              String(item.created_at),
                            ).toLocaleDateString("en-ZA", {
                              day: "2-digit",
                              month: "short",
                            });
                          } catch {
                            return String(item.created_at).slice(0, 10);
                          }
                        })()
                      : "—";
                  const titleTopT =
                    [item?.year, item?.make_name].filter(Boolean).join(" ") ||
                    "Vehicle";
                  const titleBottomT =
                    item?.derivative_name || modelLabel(item?.model_name);
                  const _mmCodeT = resolveSubMmCode(item || {});
                  return (
                    <TouchableOpacity
                      key={item.id}
                      testID={`submission-card-${item.id}`}
                      activeOpacity={0.85}
                      onPress={() =>
                        router.push({
                          pathname: "/(app)/vehicle/[id]",
                          params: {
                            id: item.id,
                            from: "/(app)/submissions",
                          },
                        } as any)
                      }
                      style={styles.webTableRow}
                    >
                      <View style={styles.webTableThumbCol}>
                        {item?.front_photo ? (
                          <Image
                            source={{ uri: item.front_photo }}
                            style={styles.webTableThumb}
                            resizeMode="cover"
                          />
                        ) : (
                          <View
                            style={[
                              styles.webTableThumb,
                              styles.webTableThumbEmpty,
                            ]}
                          >
                            <Ionicons
                              name="car-outline"
                              size={16}
                              color={colors.textDisabled}
                            />
                          </View>
                        )}
                      </View>
                      <View
                        style={[styles.webTableCell, { flex: 3 }]}
                      >
                        <Text
                          style={styles.webTableTitle}
                          numberOfLines={1}
                        >
                          {titleTopT}
                        </Text>
                        {titleBottomT ? (
                          <Text
                            style={styles.webTableSubtitle}
                            numberOfLines={1}
                          >
                            {titleBottomT}
                          </Text>
                        ) : null}
                        {_mmCodeT ? (
                          <Text
                            style={styles.webTableMmLine}
                            numberOfLines={1}
                            testID="webtable-mm-code"
                          >
                            MM {_mmCodeT}
                          </Text>
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.webTableCell,
                          { width: 120, alignItems: "flex-end" },
                        ]}
                      >
                        <Text style={styles.webTableValue}>
                          {fmtKm(item?.mileage)}
                        </Text>
                      </View>
                      <View style={[styles.webTableCell, { width: 120 }]}>
                        <View
                          style={[
                            styles.webTableStatusChip,
                            { borderColor: statusColor + "66" },
                          ]}
                        >
                          <View
                            style={[
                              styles.webTableStatusDot,
                              { backgroundColor: statusColor },
                            ]}
                          />
                          <Text
                            style={[
                              styles.webTableStatusTxt,
                              { color: statusColor },
                            ]}
                          >
                            {statusTxt}
                          </Text>
                        </View>
                      </View>
                      <View
                        style={[
                          styles.webTableCell,
                          { width: 140, alignItems: "flex-end" },
                        ]}
                      >
                        <Text
                          style={
                            item?.dealer_offer_zar != null
                              ? styles.webTableValueBold
                              : styles.webTableValueMuted
                          }
                        >
                          {item?.dealer_offer_zar != null
                            ? fmtMoneyZar(item.dealer_offer_zar)
                            : "—"}
                        </Text>
                      </View>
                      <View style={[styles.webTableCell, { width: 110 }]}>
                        <Text style={styles.webTableValue}>
                          {submittedShort}
                        </Text>
                      </View>
                      <View style={styles.webTableCaretCol}>
                        <Ionicons
                          name="chevron-forward"
                          size={16}
                          color={colors.textDisabled}
                        />
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
  );
}
