import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { getMakeIcon } from "@/src/utils/makeIcons";
import { resolveSubMmCode, computeDealBucket, fmtKm, fmtMoneyZar } from "@/src/features/submissions/model";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import { WebQuickKV } from "@/src/features/submissions/WebBits";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Rows of the dealer desktop table. */
export function DeskSubmissionRows({ view }: { view: DashboardScreenVM }) {
  const {
    router,
    webDeskFilteredItems,
    webDeskQuickView,
    bucket,
    setWebDeskQuickView,
  } = view;
  return (
    <>
      {webDeskFilteredItems.map((item) => {
                const open = !!webDeskQuickView[item.id];
                const detailsMissing =
                  !item.year || !item.make_name || !item.model_name;
                const titleTop = detailsMissing
                  ? "Vehicle details missing"
                  : [item.year, item.make_name, item.model_name]
                      .filter(Boolean)
                      .join(" ");
                const titleBottom =
                  item.derivative_name && item.model_name
                    ? item.derivative_name
                        .toUpperCase()
                        .startsWith(item.model_name.toUpperCase())
                      ? item.derivative_name
                          .slice(item.model_name.length)
                          .trim() || item.derivative_name
                      : item.derivative_name
                    : item.derivative_name || "";
                const _mmCodeW = resolveSubMmCode(item);
                const bucket = computeDealBucket(item);
                const statusTxt =
                  bucket === "deal_done"
                    ? "Deal done"
                    : bucket === "no_deal"
                      ? "No deal"
                      : "Pending";
                const statusDotColor =
                  bucket === "deal_done"
                    ? "#4ADE80"
                    : bucket === "no_deal"
                      ? "#EF4444"
                      : "#B9B9B9";
                const submittedWhen = (() => {
                  if (!item.created_at) return { date: "—", ago: "" };
                  try {
                    const d = new Date(String(item.created_at));
                    const date = d.toLocaleDateString("en-ZA", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                    });
                    const diffMs = Date.now() - d.getTime();
                    const days = Math.floor(diffMs / 86_400_000);
                    const ago =
                      days <= 0
                        ? "Today"
                        : days === 1
                          ? "Yesterday"
                          : `${days} days ago`;
                    return { date, ago };
                  } catch {
                    return {
                      date: String(item.created_at).slice(0, 10),
                      ago: "",
                    };
                  }
                })();
                const conditionScore =
                  typeof item.condition === "number"
                    ? item.condition.toFixed(1)
                    : "—";
                return (
                  <View
                    key={item.id}
                    style={webDeskStyles.rowCard}
                    testID={`web-submissions-row-${item.id}`}
                  >
                    <TouchableOpacity
                      activeOpacity={0.9}
                      onPress={() =>
                        router.push({
                          pathname: "/(app)/vehicle/[id]",
                          params: {
                            id: item.id,
                            from: "/(app)/submissions",
                          },
                        } as any)
                      }
                      style={webDeskStyles.rowBody}
                    >
                      {/* Thumb — contain to letterbox mixed-aspect photos */}
                      <View style={webDeskStyles.thumbCol}>
                        {item.front_photo ? (
                          <Image
                            source={{ uri: item.front_photo }}
                            style={webDeskStyles.thumb}
                            resizeMode="contain"
                          />
                        ) : (
                          <View
                            style={[
                              webDeskStyles.thumb,
                              webDeskStyles.thumbEmpty,
                            ]}
                          >
                            <Ionicons
                              name="car-outline"
                              size={28}
                              color="#B9B9B9"
                            />
                          </View>
                        )}
                      </View>
                      {/* Vehicle */}
                      <View style={[webDeskStyles.cell, { flex: 3 }]}>
                        <View style={webDeskStyles.vehRowInner}>
                          {(() => {
                            // Make-icon pack (Oct 2026): 63 real emblems
                            // registered in `getMakeIcon`; placeholders /
                            // unknown makes resolve to `null` so this cell
                            // falls back to text-only without a broken box.
                            // Phase 2 (Nov 2026): bumped from 28 px to a
                            // 56 px tile with the emblem at 44 px so the
                            // transparent padding varies across brand
                            // files don't make smaller emblems (e.g.
                            // VW roundel) look lost.
                            const _makeIcon = getMakeIcon(item.make_name);
                            return _makeIcon ? (
                              <View style={webDeskStyles.rowMakeTile}>
                                <Image
                                  testID={`web-submissions-row-makeicon-${item.id}`}
                                  source={_makeIcon}
                                  style={webDeskStyles.rowMakeIcon}
                                  resizeMode="contain"
                                  accessibilityLabel={item.make_name ?? undefined}
                                />
                              </View>
                            ) : null;
                          })()}
                          <View style={webDeskStyles.vehTextCol}>
                            <Text
                              style={webDeskStyles.vehTitle}
                              numberOfLines={2}
                            >
                              {titleTop}
                            </Text>
                            {titleBottom ? (
                              <Text
                                style={webDeskStyles.vehSubtitle}
                                numberOfLines={2}
                              >
                                {titleBottom}
                              </Text>
                            ) : null}
                            {_mmCodeW ? (
                              <Text
                                style={webDeskStyles.vehMmLine}
                                numberOfLines={1}
                                testID="web-submission-mm-code"
                              >
                                MM {_mmCodeW}
                              </Text>
                            ) : null}
                            <View style={webDeskStyles.refRow}>
                              <Text style={webDeskStyles.vehRef}>
                                {item.reference || "—"}
                              </Text>
                              {detailsMissing ? (
                                <View style={webDeskStyles.missingChip}>
                                  <Text style={webDeskStyles.missingChipTxt}>
                                    Details missing
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                          </View>
                        </View>
                      </View>
                      {/* Mileage */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <Text style={webDeskStyles.cellValue}>
                          {fmtKm(item?.mileage)}
                        </Text>
                      </View>
                      {/* Condition */}
                      <View style={[webDeskStyles.cell, { width: 140, alignItems: "center" }]}>
                        <Text style={webDeskStyles.conditionScore}>
                          {conditionScore}
                          <Text style={webDeskStyles.conditionDenom}>
                            {" "}
                            / 10
                          </Text>
                        </Text>
                        <View style={webDeskStyles.conditionTiles}>
                          {(
                            [
                              item.condition_mechanical,
                              item.condition_cosmetic,
                              item.condition_interior,
                              item.condition_general,
                            ] as (number | null | undefined)[]
                          ).map((v, i) => (
                            <View
                              key={i}
                              style={webDeskStyles.conditionTile}
                            >
                              <Text style={webDeskStyles.conditionTileTxt}>
                                {typeof v === "number" ? String(v) : "—"}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </View>
                      {/* Recon est. — Rev C: now reads server-side alias */}
                      <View style={[webDeskStyles.cell, { width: 110, alignItems: "center" }]}>
                        {item.recon_total_zar != null ? (
                          <Text style={webDeskStyles.cellValue}>
                            {fmtMoneyZar(item.recon_total_zar)}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>—</Text>
                        )}
                      </View>
                      {/* My offer */}
                      <View style={[webDeskStyles.cell, { width: 130, alignItems: "center" }]}>
                        {item.dealer_offer_zar != null ? (
                          <Text style={webDeskStyles.cellValueBold}>
                            {fmtMoneyZar(item.dealer_offer_zar)}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>Not set</Text>
                        )}
                      </View>
                      {/* Status */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <View style={webDeskStyles.statusChip}>
                          <View
                            style={[
                              webDeskStyles.statusDot,
                              { backgroundColor: statusDotColor },
                            ]}
                          />
                          <Text style={webDeskStyles.statusTxt}>
                            {statusTxt}
                          </Text>
                        </View>
                      </View>
                      {/* Submitted by — Phase 2 (Nov 2026). Reads the
                          `submitted_by_name` field persisted at submit
                          time (NOT the currently-logged-in user). Shows
                          an em-dash when absent so the column renders
                          cleanly without a "Unknown" / stale-user leak. */}
                      <View style={[webDeskStyles.cell, { width: 150, alignItems: "center" }]}>
                        {item.submitted_by_name &&
                        String(item.submitted_by_name).trim() ? (
                          <Text
                            style={webDeskStyles.cellValue}
                            numberOfLines={1}
                            testID={`web-submissions-row-submitted-by-${item.id}`}
                          >
                            {String(item.submitted_by_name).trim()}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>—</Text>
                        )}
                      </View>
                      {/* Submitted */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <Text style={webDeskStyles.cellValue}>
                          {submittedWhen.date}
                        </Text>
                        {submittedWhen.ago ? (
                          <Text style={webDeskStyles.cellMuted}>
                            {submittedWhen.ago}
                          </Text>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                    {/* Actions column */}
                    <View style={webDeskStyles.actionsCol}>
                      <TouchableOpacity
                        testID={`web-submissions-row-${item.id}-view`}
                        onPress={() =>
                          router.push({
                            pathname: "/(app)/vehicle/[id]",
                            params: {
                              id: item.id,
                              from: "/(app)/submissions",
                            },
                          } as any)
                        }
                        activeOpacity={0.85}
                        style={webDeskStyles.viewBtn}
                      >
                        <Text style={webDeskStyles.viewBtnTxt}>
                          View valuation →
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        testID={`web-submissions-row-${item.id}-quickview-toggle`}
                        onPress={(e: any) => {
                          try {
                            e?.stopPropagation?.();
                          } catch (e) { console.warn("Ignored error:", e); }
                          setWebDeskQuickView((cur) => ({
                            ...cur,
                            [item.id]: !cur[item.id],
                          }));
                        }}
                        activeOpacity={0.85}
                        style={webDeskStyles.quickBtn}
                      >
                        <Text style={webDeskStyles.quickBtnTxt}>
                          Quick view {open ? "↑" : "⌄"}
                        </Text>
                      </TouchableOpacity>
                    </View>
                    {/* Quick-view disclosure panel */}
                    {open ? (
                      <View
                        testID={`web-submissions-row-${item.id}-quickview-panel`}
                        style={webDeskStyles.quickPanel}
                      >
                        <Text style={webDeskStyles.quickPanelLabel}>
                          QUICK VIEW · {item.reference || "—"}
                        </Text>
                        <View style={webDeskStyles.quickPanelCols}>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="car-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Vehicle details
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Transmission"
                              value={(item as any)?.transmission || "—"}
                            />
                            <WebQuickKV
                              label="Fuel type"
                              value={(item as any)?.fuel_type || "—"}
                            />
                            <WebQuickKV
                              label="Colour"
                              value={item.colour || "—"}
                            />
                            <WebQuickKV
                              label="Licence disk"
                              value={
                                (item as any)?.license_disk_status || "Not available"
                              }
                            />
                            <WebQuickKV
                              label="Photos"
                              value={
                                item.front_photo ? "At least 1" : "Not available"
                              }
                            />
                          </View>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="construct-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Condition & Recon
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Overall score"
                              value={
                                typeof item.condition === "number"
                                  ? `${item.condition.toFixed(1)} / 10`
                                  : "Not available"
                              }
                            />
                            <WebQuickKV
                              label="Previous accident"
                              value="Not available"
                            />
                            <WebQuickKV
                              label="Paint evidence"
                              value="Not available"
                            />
                            <WebQuickKV
                              label="Recon total"
                              value={
                                item.recon_total_zar != null
                                  ? fmtMoneyZar(item.recon_total_zar)
                                  : "Not available"
                              }
                            />
                          </View>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="document-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Submission & Reports
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Submitted by"
                              value={item.submitted_by_name || "—"}
                            />
                            <WebQuickKV
                              label="Dealership"
                              value={item.company_name || item.dealer_name || "—"}
                            />
                            <WebQuickKV
                              label="VIN reports"
                              value="Open vehicle to view"
                            />
                            <WebQuickKV
                              label="Market estimate"
                              value="Open vehicle to view"
                            />
                          </View>
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}
    </>
  );
}
