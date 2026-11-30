import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ManualTextField } from "@/src/features/submit/fields";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

/** Mileage, colour, VIN, engine number and the unseen option. */
export function SubmitVehicleDetails({ view }: { view: SubmitVehicleVM }) {
  const {
    styles,
    make,
    fuelType,
    yearOfProduction,
    transmission,
    model,
    derivative,
    yearRegistered,
    unseen,
    manualEntry,
    derivativeMmCode,
    setUnseen,
    setManualEntry,
    openWheel,
    colors,
    Field,
    setMake,
    setFuelType,
    setYearOfProduction,
    setTransmission,
    setModel,
    setDerivative,
    setYearRegistered,
    setError,
    setVariantYearRange,
    variantYearRange,
  } = view;
  return (
    <>
      <Text style={styles.sectionTitle}>VEHICLE SPECIFICATION</Text>
          {manualEntry ? (
            <>
              {/* Manual / free-text mode — for vehicles older than the
                  M&M catalogue or rare imports not in the picker.
                  Values are typed straight into the payload; the
                  backend stamps them with a sentinel `FREETEXT` M&M
                  code so the valuation pipeline knows to skip the
                  Kredo variant lookup. */}
              <View style={styles.manualBanner} testID="manual-entry-banner">
                <Ionicons name="create-outline" size={16} color={colors.warning} />
                <Text style={styles.manualBannerText}>
                  Manual entry — this submission won&apos;t carry an M&amp;M code and will be tagged for admin review.
                </Text>
              </View>
              <ManualTextField styles={styles} colors={colors} label="Make" value={make} onChange={setMake} testID="pick-make" hint="e.g. Ferrari" />
              <ManualTextField styles={styles} colors={colors} label="Fuel Type" value={fuelType} onChange={setFuelType} testID="pick-fuel" hint="e.g. Petrol" />
              <ManualTextField
                styles={styles} colors={colors}
                label="Year of Production"
                value={yearOfProduction?.toString() ?? null}
                onChange={(v) => setYearOfProduction(v ? parseInt(v, 10) : null)}
                testID="pick-yop"
                hint="e.g. 1981"
                numeric
                maxLength={4}
              />
              <ManualTextField styles={styles} colors={colors} label="Transmission" value={transmission} onChange={setTransmission} testID="pick-trans" hint="Manual / Automatic" />
              <ManualTextField styles={styles} colors={colors} label="Model" value={model} onChange={setModel} testID="pick-model" hint="e.g. 308 GTSi" />
              <ManualTextField styles={styles} colors={colors} label="Derivative" value={derivative} onChange={setDerivative} testID="pick-deriv" hint="e.g. 2.9 V8 Coupe" />
              <ManualTextField
                styles={styles} colors={colors}
                label="Year Registered"
                value={yearRegistered?.toString() ?? null}
                onChange={(v) => setYearRegistered(v ? parseInt(v, 10) : null)}
                testID="pick-yr-reg"
                hint="e.g. 1981"
                numeric
                maxLength={4}
              />
            </>
          ) : (
            <>
              <Field label="Make" value={make} onPress={() => openWheel("make")} testID="pick-make" />
              <Field label="Fuel Type" value={fuelType} onPress={() => make ? openWheel("fuel_type") : setError("Choose Make first")} testID="pick-fuel" />
              <Field label="Year of Production" value={yearOfProduction?.toString() ?? null} onPress={() => fuelType ? openWheel("year_of_production") : setError("Choose Fuel first")} testID="pick-yop" />
              <Field label="Transmission" value={transmission} onPress={() => yearOfProduction ? openWheel("transmission") : setError("Choose Year first")} testID="pick-trans" />
              <Field label="Model" value={model} onPress={() => transmission ? openWheel("model") : setError("Choose Transmission first")} testID="pick-model" />
              <Field label="Derivative" value={derivative} onPress={() => model ? openWheel("derivative") : setError("Choose Model first")} testID="pick-deriv" />
              {derivativeMmCode ? (
                <View style={styles.mmCodeHint} testID="submit-derivative-mm-code">
                  <Text style={styles.mmCodeHintLabel}>M&M code</Text>
                  <Text style={styles.mmCodeHintValue}>{derivativeMmCode}</Text>
                </View>
              ) : null}
              <Field label="Year Registered" value={yearRegistered?.toString() ?? null} onPress={() => openWheel("year_registered")} testID="pick-yr-reg" />
            </>
          )}
          {/* Manual-entry toggle — sits at the very end of the Vehicle
              Specification group so it doesn't distract from the
              picker path for the 99% case. */}
          <TouchableOpacity
            style={styles.manualToggle}
            onPress={() => {
              // Flipping mode clears any half-completed picker state
              // so we never send a "make from picker + year_of_production
              // typed in" hybrid payload the backend can't square with
              // the Kredo catalogue.
              setManualEntry((v) => {
                const next = !v;
                setMake(null); setFuelType(null); setYearOfProduction(null);
                setTransmission(null); setModel(null); setDerivative(null);
                setYearRegistered(null);
                setVariantYearRange(null);
                setError(null);
                return next;
              });
            }}
            testID="toggle-manual-entry"
            activeOpacity={0.75}
          >
            <Ionicons
              name={manualEntry ? "list-outline" : "create-outline"}
              size={16}
              color={colors.primary}
            />
            <Text style={styles.manualToggleText}>
              {manualEntry
                ? "Switch back to the model picker"
                : "Can't find your vehicle? Enter manually"}
            </Text>
          </TouchableOpacity>
          {(() => {
            // Show a contextual notice about registration year vs the
            // variant's actual manufacture range from Kredo. Skipped
            // entirely for free-text entries since they don't carry
            // an M&M variant reference.
            if (manualEntry) return null;
            if (!yearRegistered || !variantYearRange) return null;
            const { min, max } = variantYearRange;
            if (yearRegistered < min) {
              return (
                <View style={styles.regNoticeErr} testID="reg-notice-before-manuf">
                  <Ionicons name="close-circle" size={14} color={colors.danger} />
                  <Text style={styles.regNoticeErrText}>
                    This variant was first manufactured in {min}. Registration in {yearRegistered} isn&apos;t possible for this model.
                  </Text>
                </View>
              );
            }
            if (yearRegistered > max) {
              return (
                <View style={styles.regNoticeWarn} testID="reg-notice-post-discontinued">
                  <Ionicons name="alert-circle" size={14} color={colors.warning} />
                  <Text style={styles.regNoticeWarnText}>
                    This variant was discontinued after {max}. Your vehicle is registered in {yearRegistered} — you can still submit, but TradeAPP will use {max} as the reference model year for valuation.
                  </Text>
                </View>
              );
            }
            return (
              <View style={styles.regNoticeOk} testID="reg-notice-ok">
                <Ionicons name="checkmark-circle" size={14} color={colors.success} />
                <Text style={styles.regNoticeOkText}>
                  Manufactured {min}–{max}. Registration year matches.
                </Text>
              </View>
            );
          })()}

          {/* ---- Vehicle Unseen toggle ----
              Sits between the identity section and the condition rating
              so the dealer sees it BEFORE they start rating anything.
              Toggling it ON hides the condition, service-history,
              damage and reconditioning sections entirely (see the
              `{!unseen && ...}` guards below), relaxes backend
              validation, and stamps the resulting valuation with the
              "Vehicle Unseen, Subject to View & Less to Spend" banner
              across the PDF and every UI. */}
          <View style={styles.unseenBox}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.unseenTitle}>
                <Ionicons name="eye-off-outline" size={13} color={colors.textSecondary} />  Vehicle Unseen — Subject to View
              </Text>
              <Text style={styles.unseenHint}>
                Turn this on if you have NOT physically inspected the vehicle.
                Condition rating, service history, damage & reconditioning will
                be skipped. TradeAPP will price it as an unseen desktop
                valuation ({'"Less to Spend"'}).
              </Text>
            </View>
            <TouchableOpacity
              testID="unseen-toggle"
              accessibilityRole="switch"
              accessibilityState={{ checked: unseen }}
              onPress={() => setUnseen((v) => !v)}
              style={[styles.unseenSwitch, unseen && styles.unseenSwitchOn]}
            >
              <View style={[styles.unseenKnob, unseen && styles.unseenKnobOn]} />
            </TouchableOpacity>
          </View>
    </>
  );
}
