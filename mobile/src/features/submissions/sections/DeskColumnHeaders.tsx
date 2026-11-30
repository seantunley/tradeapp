import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import type { WebDeskSortKey } from "@/src/features/submissions/deskTypes";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Sortable column headers of the dealer desktop table. */
export function DeskColumnHeaders({ view }: { view: DashboardScreenVM }) {
  const {
    webDeskSortDir,
    webDeskSortKey,
    webDeskToggleSort,
  } = view;
  return (
    <View style={webDeskStyles.colHeadRow}>
                {/* Thumb spacer — matches the 96px thumbCol in each data row
                    so every header cell sits directly above its matching data
                    cell. Without this, all non-Vehicle headers were offset
                    ~108px to the left of their data. */}
                <View style={webDeskStyles.colHeadThumbSpacer} />
                {(
                  [
                    { k: "vehicle", label: "Vehicle", flex: 3, align: "left" },
                    { k: "mileage", label: "Mileage", width: 120, align: "center" },
                    { k: "condition", label: "Condition", width: 140, align: "center" },
                    { k: "recon", label: "Recon est.", width: 110, align: "center" },
                    { k: "offer", label: "My offer", width: 130, align: "center" },
                    { k: "status", label: "Status", width: 120, align: "center" },
                    // Phase 2 (Nov 2026): Submitted-by column. Not sortable
                    // — the current sort set is purely numeric/date/status;
                    // sorting by a free-text name doesn't match the usage
                    // patterns dealers have described. Rendered as a
                    // non-pressable `View` so the sort affordance is
                    // absent (consistent signal to the user).
                    { k: "submitted_by", label: "Submitted by", width: 150, align: "center", sortable: false },
                    { k: "submitted", label: "Submitted", width: 120, align: "center" },
                  ] as {
                    k: WebDeskSortKey | "submitted_by";
                    label: string;
                    flex?: number;
                    width?: number;
                    align: "left" | "center";
                    sortable?: boolean;
                  }[]
                ).map((c) => {
                  const isSortable = c.sortable !== false;
                  const active = isSortable && webDeskSortKey === (c.k as WebDeskSortKey);
                  const dirIcon = !active
                    ? "swap-vertical"
                    : webDeskSortDir === "asc"
                      ? "caret-up"
                      : "caret-down";
                  // Non-sortable columns render as a plain View (no onPress,
                  // no sort chevron) so the header reads as a label only.
                  const Container: any = isSortable ? TouchableOpacity : View;
                  return (
                    <Container
                      key={c.k}
                      {...(isSortable
                        ? {
                            activeOpacity: 0.75,
                            onPress: () => webDeskToggleSort(c.k as WebDeskSortKey),
                          }
                        : {})}
                      style={[
                        webDeskStyles.colHeadCell,
                        c.flex ? { flex: c.flex } : null,
                        c.width ? { width: c.width } : null,
                        c.align === "center" ? { justifyContent: "center" as any } : null,
                      ]}
                    >
                      <Text
                        style={[
                          webDeskStyles.colHeadTxt,
                          active && { color: "#F5F5F5" },
                        ]}
                      >
                        {c.label}
                      </Text>
                      {isSortable ? (
                        <Ionicons
                          name={dirIcon as any}
                          size={11}
                          color={active ? "#F5F5F5" : "#B9B9B9"}
                        />
                      ) : null}
                    </Container>
                  );
                })}
              </View>
  );
}
