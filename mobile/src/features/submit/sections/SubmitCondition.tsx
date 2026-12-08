import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, TextInput, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatIsoMonthYear } from "@/src/components/MonthYearPicker";
import { formatMoneyInput } from "@/src/utils/format";
import { PHOTO_ORDER, ratingColor, ratingLabelFor } from "@/src/features/submit/options";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

/** The small round gallery button in a photo slot's corner on a phone (#619). */
export const galleryCorner = {
  position: "absolute", top: 4, right: 4, width: 26, height: 26, borderRadius: 13,
  backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center",
} as const;

/** Condition ratings, service history and warranty (skipped for unseen vehicles). */
export function SubmitCondition({ view }: { view: SubmitVehicleVM }) {
  const {
    styles,
    mileage,
    unseen,
    mechanicalRating,
    cosmeticRating,
    interiorRating,
    historyRating,
    serviceHistory,
    lastServiceDate,
    lastServiceMileage,
    factoryWarrantyStatus,
    maintenancePlanStatus,
    servicePlanStatus,
    photos,
    setMileage,
    setMechanicalRating,
    setCosmeticRating,
    setInteriorRating,
    setHistoryRating,
    setLastServiceMileage,
    setFactoryWarrantyStatus,
    setMaintenancePlanStatus,
    setServicePlanStatus,
    setDatePickerOpen,
    openWheel,
    pickPhoto,
    colors,
    Field,
    RatingDots,
  } = view;
  const touch = isTouchScreen();
  return (
    <>
      {!unseen ? (
          <>
          <Text style={styles.sectionTitle}>CONDITION</Text>
          <Text style={styles.sectionHint}>
            Four pillars — weighted average forms the overall condition score
            (Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%).
          </Text>

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Mechanical Health</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(mechanicalRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(mechanicalRating, colors) }]}>
                {mechanicalRating != null ? `${mechanicalRating}/10 · ${ratingLabelFor(mechanicalRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={mechanicalRating} onChange={setMechanicalRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Cosmetic Appearance</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(cosmeticRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(cosmeticRating, colors) }]}>
                {cosmeticRating != null ? `${cosmeticRating}/10 · ${ratingLabelFor(cosmeticRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={cosmeticRating} onChange={setCosmeticRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Interior Condition</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(interiorRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(interiorRating, colors) }]}>
                {interiorRating != null ? `${interiorRating}/10 · ${ratingLabelFor(interiorRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={interiorRating} onChange={setInteriorRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>General Condition</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(historyRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(historyRating, colors) }]}>
                {historyRating != null ? `${historyRating}/10 · ${ratingLabelFor(historyRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={historyRating} onChange={setHistoryRating} />

          <Text style={styles.sectionTitle}>SERVICE HISTORY</Text>
          <Field label="Service History" value={serviceHistory} hint="Choose service history" onPress={() => openWheel("service_history")} testID="pick-service" />
          <View style={styles.row2}>
            <View style={{ flex: 1 }}>
              <Text style={styles.subLabel}>LAST SERVICE DATE</Text>
              <TouchableOpacity
                testID="pick-last-service-date"
                style={styles.dateBtn}
                onPress={() => setDatePickerOpen(true)}
              >
                <Ionicons name="calendar-outline" size={16} color={colors.textSecondary} />
                <Text style={[styles.dateBtnText, !lastServiceDate && styles.dateBtnPlaceholder]}>
                  {lastServiceDate ? (lastServiceDate === "TBC" ? "TBC" : formatIsoMonthYear(lastServiceDate)) : "Tap to pick"}
                </Text>
              </TouchableOpacity>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.subLabel}>LAST SERVICE MILEAGE</Text>
              <TextInput style={styles.input} value={lastServiceMileage} onChangeText={(t) => setLastServiceMileage(formatMoneyInput(t))} placeholder="TBC" placeholderTextColor={colors.textDisabled} keyboardType="numeric" />
            </View>
          </View>

          {/* --- Factory Warranty, Maintenance Plan & Service Plan --- */}
          <Text style={styles.sectionTitle}>WARRANTY, MAINTENANCE &amp; SERVICE PLAN</Text>
          <Text style={styles.helpText}>
            Is the vehicle under Factory Warranty, Maintenance Plan and/or Service Plan?
          </Text>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Factory Warranty</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = factoryWarrantyStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`fw-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setFactoryWarrantyStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "shield-checkmark" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Maintenance Plan</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = maintenancePlanStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`mp-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setMaintenancePlanStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "construct" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Service Plan</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = servicePlanStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`sp-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setServicePlanStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "build" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          </>
          ) : null}
          {/* --- end !unseen: CONDITION + SERVICE HISTORY --- */}

          <Text style={styles.sectionTitle}>ODOMETER</Text>
          <TextInput testID="mileage-input" style={styles.input} value={mileage} onChangeText={(t) => setMileage(formatMoneyInput(t))} placeholder="Current mileage (km)" placeholderTextColor={colors.textDisabled} keyboardType="numeric" />

          <Text style={styles.sectionTitle}>PHOTOS</Text>
          <View style={styles.photoGrid}>
            {PHOTO_ORDER.map((p) => (
              <View key={p.key} style={{ width: "31.5%" }}>
                {/* The camera on a phone, the file picker on a computer; the corner button opens the gallery (#619). */}
                <TouchableOpacity style={[styles.photoBox, { width: "100%" }]} onPress={() => pickPhoto(p.key)} testID={`photo-${p.key}`}>
                  {photos[p.key] ? (
                    <Image source={{ uri: photos[p.key] }} style={styles.photo} />
                  ) : (
                    <View style={styles.photoEmpty}>
                      <Ionicons name="camera-outline" size={20} color={colors.textSecondary} />
                    </View>
                  )}
                  <Text style={styles.photoLabel} numberOfLines={1}>{p.label}</Text>
                </TouchableOpacity>
                {touch ? (
                  <TouchableOpacity onPress={() => pickPhoto(p.key, "gallery")} testID={`photo-gallery-${p.key}`} hitSlop={8}
                    accessibilityRole="button" accessibilityLabel={`Choose the ${p.label} photo from your gallery`} style={galleryCorner}>
                    <Ionicons name="images-outline" size={14} color="#fff" />
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
          </View>
    </>
  );
}
