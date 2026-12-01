import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatMoneyInput } from "@/src/utils/format";
import { fmtZar } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Price controls and price history on narrower screens. */
export function SubmissionActions({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    selected,
    isWideGrid,
    openPriceUpdate,
    priceInput,
    setPriceInput,
    priceSubmitting,
    handlePrice,
    notesInput,
    setNotesInput,
  } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  return (
    <>
      {/* ================= MARKET VALUES (TU snapshot) ================= */}
              {/* Batch B.5: moved to the right rail on wide web.
                  On narrow web the right rail collapses and this card
                  is rendered at the end of the scroll by the fallback
                  render below. */}

              {/* ================= DEALER OFFER HISTORY ================= */}
              {/* Batch B.5: moved to the right rail on wide web. */}

              {/* ================= PRICE OFFER (bottom) ================= */}
              {/* Anchored at the bottom of the scroll so the admin has
                  reviewed vehicle details, condition, compares, and the
                  Kredo market values immediately above before committing
                  a number. */}
              {/* Batch B.5: on wide web, Price Offer + Offer History are
                  rendered inside the sticky right rail below. On narrow
                  web + native they stay in the main flow here. */}
              {!isWideGrid ? (
              <View style={styles.priceBox}>
                <View style={styles.priceBoxHeader}>
                  <Text style={styles.boxTitle}>Price offer</Text>
                  {selected.status === "priced" && selected.price !== null ? (
                    <Text style={styles.priceBadge}>R {selected.price?.toLocaleString()}</Text>
                  ) : null}
                </View>
                {selected.status === "priced" && selected.price !== null ? (
                  <View>
                    {selected.price_notes ? (
                      <Text style={styles.priceNotesReadout} numberOfLines={4}>
                        {selected.price_notes}
                      </Text>
                    ) : null}
                    <TouchableOpacity
                      testID="admin-open-price-update"
                      style={styles.priceUpdateBtn}
                      onPress={openPriceUpdate}
                    >
                      <Ionicons name="create-outline" size={16} color="#fff" />
                      <Text style={styles.priceUpdateBtnText}>Update Price</Text>
                    </TouchableOpacity>
                    <Text style={styles.priceUpdateHint}>
                      A reason for the change is required and will be logged in
                      the price history.
                    </Text>
                  </View>
                ) : (
                  <>
                    <View style={styles.priceInputRow}>
                      <View style={styles.priceInputWrap}>
                        <Text style={styles.currencyLabel}>R</Text>
                        <TextInput
                          testID="admin-price-input"
                          style={styles.priceInput}
                          value={priceInput}
                          onChangeText={(t) => setPriceInput(formatMoneyInput(t))}
                          placeholder="Enter price"
                          placeholderTextColor={colors.textDisabled}
                          keyboardType="numeric"
                        />
                      </View>
                      <TouchableOpacity
                        testID="admin-send-offer-button"
                        style={[styles.sendBtn, priceSubmitting && { opacity: 0.6 }]}
                        onPress={handlePrice}
                        disabled={priceSubmitting}
                      >
                        {priceSubmitting ? (
                          <ActivityIndicator size="small" color="#fff" />
                        ) : (
                          <Text style={styles.sendBtnText}>Send offer</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                    <TextInput
                      testID="admin-notes-input"
                      style={styles.notesInput}
                      value={notesInput}
                      onChangeText={setNotesInput}
                      placeholder="Notes for dealer (optional)"
                      placeholderTextColor={colors.textDisabled}
                      multiline
                    />
                  </>
                )}
              </View>
              ) : null}

              {/* ================= OFFER HISTORY ================= */}
              {!isWideGrid && selected.price_history && selected.price_history.length > 0 ? (
                <View style={styles.analysisBox}>
                  <Text style={styles.boxTitle}>Offer history</Text>
                  {selected.price_history.map((p, i) => (
                    <View key={p.id || i} style={styles.offerRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.offerPrice}>
                          {fmtZar(p.new_price)}
                          {p.previous_price != null ? (
                            <Text style={styles.offerNote}>
                              {"   was "}{fmtZar(p.previous_price)}
                            </Text>
                          ) : null}
                        </Text>
                        {p.comment ? (
                          <Text style={styles.offerNote}>{p.comment}</Text>
                        ) : null}
                        {p.new_notes ? (
                          <Text style={styles.offerNote}>{p.new_notes}</Text>
                        ) : null}
                      </View>
                      <View>
                        <Text style={styles.offerMeta}>
                          {p.at ? new Date(p.at).toLocaleString("en-ZA") : "—"}
                        </Text>
                        {p.admin_name ? (
                          <Text style={styles.offerMeta}>{p.admin_name}</Text>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
    </>
  );
}
