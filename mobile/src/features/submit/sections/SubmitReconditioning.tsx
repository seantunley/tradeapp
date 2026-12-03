import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, TextInput, Image, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatMoneyInput } from "@/src/utils/format";
import { PAINT_QUALITY_OPTIONS, ACCIDENT_DAMAGE_OPTIONS, MAX_RECON_PHOTOS } from "@/src/features/submit/options";
import { type WheelField } from "@/src/features/submit/fields";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

/**
 * Reconditioning items with photos and costs (skipped for unseen vehicles). `part` (trade-flow stepper, #193): only
 * paint and accident damage ("damage"), or the recon lines ("recon"); unset renders it all, with the submit button.
 */
export function SubmitReconditioning({ view, part }: { view: SubmitVehicleVM; part?: "damage" | "recon" }) {
  const {
    styles,
    unseen,
    paintEvidence,
    paintQuality,
    accidentDamage,
    accidentTypes,
    reconItems,
    reconTotal,
    submitting,
    error,
    setPaintEvidence,
    setPaintQuality,
    setAccidentDamage,
    setAccidentTypes,
    openWheel,
    addReconItem,
    updateReconItem,
    removeReconItem,
    addReconPhoto,
    removeReconPhoto,
    handleSubmit,
    colors,
  } = view;
  return (
    <>
      {!unseen ? (
          <>
          {!part || part === "damage" ? (<>
          <Text style={styles.sectionTitle}>DAMAGE</Text>
          <TouchableOpacity
            style={styles.checkRow}
            onPress={() => {
              setPaintEvidence((v) => {
                const next = !v;
                if (!next) setPaintQuality(null);
                return next;
              });
            }}
            testID="toggle-paint"
          >
            <View style={[styles.checkbox, paintEvidence && styles.checkboxOn]}>{paintEvidence ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
            <Text style={styles.checkText}>Evidence of paint work</Text>
          </TouchableOpacity>
          {paintEvidence ? (
            <View style={styles.subPanel}>
              <Text style={styles.subPanelLabel}>Paint repair quality</Text>
              <View style={styles.pillRow}>
                {PAINT_QUALITY_OPTIONS.map((q) => {
                  const active = paintQuality === q;
                  return (
                    <TouchableOpacity
                      key={q}
                      testID={`paint-quality-${q.toLowerCase()}`}
                      onPress={() => setPaintQuality(q)}
                      style={[styles.pill, active && styles.pillActive]}
                    >
                      <Text style={[styles.pillText, active && styles.pillTextActive]}>{q}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ) : null}

          <TouchableOpacity
            style={styles.checkRow}
            onPress={() => {
              setAccidentDamage((v) => {
                const next = !v;
                if (!next) setAccidentTypes([]);
                return next;
              });
            }}
            testID="toggle-accident"
          >
            <View style={[styles.checkbox, accidentDamage && styles.checkboxOn]}>{accidentDamage ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
            <Text style={styles.checkText}>Evidence of previous accident damage</Text>
          </TouchableOpacity>
          {accidentDamage ? (
            <View style={styles.subPanel}>
              <Text style={styles.subPanelLabel}>Damage identified · select all that apply</Text>
              {ACCIDENT_DAMAGE_OPTIONS.map((opt) => {
                const on = accidentTypes.includes(opt);
                return (
                  <TouchableOpacity
                    key={opt}
                    testID={`accident-type-${opt.split(" ")[0].toLowerCase()}`}
                    style={styles.subCheckRow}
                    onPress={() => {
                      setAccidentTypes((prev) =>
                        prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt]
                      );
                    }}
                  >
                    <View style={[styles.checkbox, on && styles.checkboxOn]}>
                      {on ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}
                    </View>
                    <Text style={styles.checkText}>{opt}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
          </>) : null}

          {!part || part === "recon" ? (<>
          <Text style={styles.sectionTitle}>RECONDITIONING COSTS</Text>
          <Text style={styles.sectionHint}>
            Add a line per area of the vehicle that needs work. Pick a category,
            enter your estimate, and attach up to {MAX_RECON_PHOTOS} photos to
            show what needs to be done.
          </Text>
          {reconItems.map((item, i) => (
            <View key={i} style={styles.reconCard}>
              <View style={styles.reconCardHeadRow}>
                <TouchableOpacity
                  testID={`recon-category-${i}`}
                  style={[styles.input, styles.reconCategoryBtn, !item.category && styles.reconCategoryBtnEmpty]}
                  onPress={() => openWheel(`recon_category:${i}` as WheelField)}
                >
                  <Text
                    style={[styles.reconCategoryText, !item.category && styles.reconCategoryTextEmpty]}
                    numberOfLines={1}
                  >
                    {item.category || "Choose area"}
                  </Text>
                  <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
                </TouchableOpacity>
                <TextInput
                  style={[styles.input, styles.reconAmountInput]}
                  value={item.amount}
                  onChangeText={(v) => updateReconItem(i, { amount: formatMoneyInput(v) })}
                  placeholder="R"
                  placeholderTextColor={colors.textDisabled}
                  keyboardType="numeric"
                  testID={`recon-amount-${i}`}
                />
                <TouchableOpacity
                  style={styles.reconRemove}
                  onPress={() => removeReconItem(i)}
                  testID={`recon-remove-${i}`}
                 accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={16} color={colors.danger} />
                </TouchableOpacity>
              </View>

              {/* Photo strip — up to MAX_RECON_PHOTOS thumbnails, then an
                  Add button. Tapping a thumbnail removes that photo. */}
              <View style={styles.reconPhotoStrip}>
                {(item.photos || []).map((p, pIdx) => (
                  <TouchableOpacity
                    key={pIdx}
                    style={styles.reconPhotoThumbWrap}
                    onPress={() => removeReconPhoto(i, pIdx)}
                    testID={`recon-photo-${i}-${pIdx}`}
                    accessibilityLabel="Tap to remove photo"
                  >
                    <Image source={{ uri: p }} style={styles.reconPhotoThumb} />
                    <View style={styles.reconPhotoBadge}>
                      <Ionicons name="close" size={10} color="#fff" />
                    </View>
                  </TouchableOpacity>
                ))}
                {(item.photos?.length ?? 0) < MAX_RECON_PHOTOS ? (
                  <TouchableOpacity
                    style={styles.reconPhotoAddBtn}
                    onPress={() => addReconPhoto(i)}
                    testID={`recon-photo-add-${i}`}
                  >
                    <Ionicons name="camera-outline" size={18} color={colors.text} />
                    <Text style={styles.reconPhotoAddText}>
                      {(item.photos?.length ?? 0) === 0
                        ? "Add photo"
                        : `${(item.photos?.length ?? 0)}/${MAX_RECON_PHOTOS}`}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.reconPhotoMaxText}>
                    Max {MAX_RECON_PHOTOS} photos
                  </Text>
                )}
              </View>
            </View>
          ))}
          <TouchableOpacity style={styles.reconAdd} onPress={addReconItem} testID="add-recon">
            <Ionicons name="add" size={16} color={colors.text} />
            <Text style={styles.reconAddText}>ADD RECON LINE</Text>
          </TouchableOpacity>
          {reconTotal > 0 ? <Text style={styles.reconTotal}>Total reconditioning: R {reconTotal.toFixed(2)}</Text> : null}
          </>) : null}
          </>
          ) : null}
          {/* --- end !unseen: DAMAGE + RECONDITIONING --- */}

          {/* The stepper (any `part`) has its own fee checkbox and submit footer. */}
          {!part ? (<>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <TouchableOpacity style={[styles.submitBtn, submitting && styles.submitBtnDisabled]} onPress={handleSubmit} disabled={submitting} testID="submit-button">
            {submitting ? <ActivityIndicator color={colors.onPrimary} /> : (<><Ionicons name="paper-plane" size={18} color={colors.onPrimary} /><Text style={styles.submitBtnText}>Submit for Pricing</Text></>)}
          </TouchableOpacity>
          </>) : null}
    </>
  );
}
