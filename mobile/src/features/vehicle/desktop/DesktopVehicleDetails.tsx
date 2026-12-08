import { modelLabel } from "@/src/utils/carName";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Vehicle details and the two-column spec cards (desktop). */
export function DesktopVehicleDetails({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    colors,
    averageRating,
    setConditionInfoOpen,
    styles,
  } = view;
  return (
    <>
      <View style={webStyles.card} testID="web-vehicle-details">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="car-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Vehicle Details</Text>
                  </View>
                </View>
                <View style={webStyles.kvGrid}>
                  {(
                    [
                      [
                        "Year registered",
                        String(sub.year_registered ?? sub.year ?? "—"),
                      ],
                      ["Make", sub.make_name || "—"],
                      ["Model", modelLabel(sub.model_name) || "—"],
                      ["Derivative", sub.derivative_name || "—"],
                      [
                        "Mileage",
                        typeof sub.mileage === "number"
                          ? `${sub.mileage.toLocaleString("en-ZA")} km`
                          : "—",
                      ],
                      ["Transmission", sub.transmission || "—"],
                      ["Fuel type", sub.fuel_type || "—"],
                      ["Colour", sub.colour || "—"],
                      [
                        "Model year run",
                        sub.variant_manufacture_range &&
                        sub.variant_manufacture_range.min &&
                        sub.variant_manufacture_range.max
                          ? sub.variant_manufacture_range.min ===
                            sub.variant_manufacture_range.max
                            ? String(sub.variant_manufacture_range.min)
                            : `${sub.variant_manufacture_range.min} – ${sub.variant_manufacture_range.max}`
                          : "—",
                      ],
                      [
                        "Year of production",
                        String(sub.year_of_production ?? sub.year ?? "—"),
                      ],
                    ] as [string, string][]
                  ).map(([k, v]) => (
                    <View key={k} style={webStyles.kv}>
                      <Text style={webStyles.kvLabel}>{k}</Text>
                      <Text style={webStyles.kvValue}>{v}</Text>
                    </View>
                  ))}
                </View>
              </View>

            {/* Overall Condition + Mileage Indicator (nested 50/50 row) */}
            <View style={webStyles.row2}>
    <View style={webStyles.card} testID="web-vehicle-condition">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="shield-checkmark-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Overall Condition
                      </Text>
                    </View>
                  </View>
                  <ConditionSection
                    sub={sub}
                    averageRating={averageRating}
                    onOpenRatingGuide={() => setConditionInfoOpen(true)}
                    colors={colors}
                    styles={styles}
                  />
                </View>
    <View
                  style={webStyles.card}
                  testID="web-vehicle-mileage-indicator"
                >
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="speedometer-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>Mileage Indicator</Text>
                    </View>
                  </View>
                  {sub.year && sub.mileage != null ? (
                    <MileageIndicator
                      year={sub.year}
                      mileageKm={sub.mileage}
                      submittedAt={sub.created_at}
                      colors={colors}
                    />
                  ) : (
                    <Text style={webStyles.cardBody}>
                      Mileage data not available.
                    </Text>
                  )}
                </View>
            </View>

            {/* Identity & Licence
                Sources, in priority order:
                  1. `sub.license_disk_info` — stored parsed object from
                     the scan at submit time (populated whether the dealer
                     scanned or had their scan auto-populate the form).
                  2. `decodeLicenseDisk(sub.license_disk_data)` — fallback
                     when the raw PDF417 string is on the submission but
                     the parsed object was never persisted (legacy docs).
                  3. Top-level `sub.license_number`, `sub.vin`,
                     `sub.engine_number`, `sub.colour` — covers
                     manual-entry submissions where the dealer never
                     scanned a disc but typed the plate / VIN / engine
                     number directly.
                Card is suppressed entirely (header + body) when zero
                rows resolve, so empty-header-only state can't occur. */}
    </>
  );
}
