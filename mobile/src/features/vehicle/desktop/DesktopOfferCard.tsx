import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** TradeAPP's offer for the vehicle, outside cover mode (desktop). */
export function DesktopOfferCard({ view }: { view: VehicleDetailView }) {
  const {
    isCoverMode,
    coverOffers,
  } = view;
  return (
    <>
      {!isCoverMode ? (
              <View
                style={webStyles.card}
                testID="web-vehicle-covers-received"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="people-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Covers Received</Text>
                  </View>
                  {coverOffers.length > 0 ? (
                    <Text style={webStyles.cardMeta}>
                      {coverOffers.length}
                    </Text>
                  ) : null}
                </View>
                {coverOffers.length === 0 ? (
                  <View
                    style={webStyles.coversEmpty}
                    testID="web-vehicle-covers-received-empty"
                  >
                    <Text style={webStyles.coversEmptyTitle}>
                      No covers received yet
                    </Text>
                    <Text style={webStyles.coversEmptyBody}>
                      When another dealer places a cover offer on this
                      vehicle, it will appear here.
                    </Text>
                  </View>
                ) : (
                  <View>
                    {coverOffers.map((offer, idx) => {
                      const ts = offer.created_at
                        ? new Date(offer.created_at).toLocaleString("en-ZA", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "";
                      const isLast = idx === coverOffers.length - 1;
                      const status = (offer.status || "").toLowerCase();
                      const statusOk = status === "accepted";
                      return (
                        <View
                          key={offer.id}
                          testID={`web-vehicle-covers-received-row-${idx}`}
                          style={[
                            webStyles.coverRow,
                            !isLast && webStyles.coverRowDivider,
                          ]}
                        >
                          <View style={webStyles.coverRowLeft}>
                            <Text
                              style={webStyles.coverAmount}
                              numberOfLines={1}
                            >
                              R {offer.price_zar.toLocaleString("en-ZA")}
                            </Text>
                            {offer.agent_name ? (
                              <Text
                                style={webStyles.coverRowAgent}
                                numberOfLines={1}
                              >
                                {offer.agent_name}
                              </Text>
                            ) : null}
                            {offer.agent_dealership_name ? (
                              <Text
                                style={webStyles.coverRowDealer}
                                numberOfLines={1}
                              >
                                {offer.agent_dealership_name}
                              </Text>
                            ) : null}
                          </View>
                          <View style={webStyles.coverRowRight}>
                            {offer.status ? (
                              <View
                                style={[
                                  webStyles.statusChip,
                                  statusOk
                                    ? webStyles.statusChipOk
                                    : webStyles.statusChipMuted,
                                ]}
                              >
                                <Text
                                  style={[
                                    webStyles.statusChipText,
                                    {
                                      color: statusOk
                                        ? "#4ADE80"
                                        : "#B9B9B9",
                                    },
                                  ]}
                                >
                                  {offer.status
                                    .charAt(0)
                                    .toUpperCase() +
                                    offer.status.slice(1).toLowerCase()}
                                </Text>
                              </View>
                            ) : null}
                            {ts ? (
                              <Text style={webStyles.coverRowMeta}>
                                {ts}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}
    </>
  );
}
