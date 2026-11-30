import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import { TextInputProxy } from "@/src/features/submissions/WebBits";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** Search, tabs and filters of the dealer desktop view. */
export function DeskFilters({ view }: { view: DashboardScreenVM }) {
  const {
    webDeskSearch,
    setWebDeskSearch,
    setWebDeskFilterNoOffer,
    webDeskFilterNoOffer,
    setWebDeskFilterMissingDetails,
    webDeskFilterMissingDetails,
    setWebDeskSortDir,
    webDeskSortDir,
  } = view;
  return (
    <View style={webDeskStyles.filtersRow}>
            <View style={webDeskStyles.searchWrap}>
              <Ionicons name="search" size={16} color="#E5E5E5" />
              <TextInputProxy
                value={webDeskSearch}
                onChangeText={setWebDeskSearch}
                placeholder="Search vehicle, reference or VIN"
                placeholderColor="#8E8E8E"
                testID="web-submissions-search"
              />
            </View>
            <TouchableOpacity
              testID="web-submissions-filter-no-offer"
              onPress={() => setWebDeskFilterNoOffer((v) => !v)}
              activeOpacity={0.85}
              style={[
                webDeskStyles.filterPill,
                webDeskFilterNoOffer && webDeskStyles.filterPillActive,
              ]}
            >
              <Ionicons
                name="document-outline"
                size={13}
                color={webDeskFilterNoOffer ? "#0C0C0C" : "#E5E5E5"}
              />
              <Text
                style={[
                  webDeskStyles.filterPillTxt,
                  webDeskFilterNoOffer && webDeskStyles.filterPillTxtActive,
                ]}
              >
                No offer recorded
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="web-submissions-filter-missing-details"
              onPress={() => setWebDeskFilterMissingDetails((v) => !v)}
              activeOpacity={0.85}
              style={[
                webDeskStyles.filterPill,
                webDeskFilterMissingDetails && webDeskStyles.filterPillActive,
              ]}
            >
              <Ionicons
                name="warning-outline"
                size={13}
                color={webDeskFilterMissingDetails ? "#0C0C0C" : "#E5E5E5"}
              />
              <Text
                style={[
                  webDeskStyles.filterPillTxt,
                  webDeskFilterMissingDetails &&
                    webDeskStyles.filterPillTxtActive,
                ]}
              >
                Missing details
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="web-submissions-sort"
              onPress={() =>
                setWebDeskSortDir((d) => (d === "asc" ? "desc" : "asc"))
              }
              activeOpacity={0.85}
              style={webDeskStyles.sortBtn}
            >
              <Text style={webDeskStyles.sortBtnTxt}>
                Submitted:{" "}
                {webDeskSortDir === "desc" ? "newest" : "oldest"}
              </Text>
              <Ionicons
                name={
                  webDeskSortDir === "desc" ? "chevron-down" : "chevron-up"
                }
                size={13}
                color="#E5E5E5"
              />
            </TouchableOpacity>
          </View>
  );
}
