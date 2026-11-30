import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { fonts } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Licence disc: stored scan, decoded fields and re-scan (desktop). */
export function DesktopLicenceDisc({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    canEditIdentity,
    identitySaving,
    identityError,
    identityDraft,
    _identityValid,
    setIdentityDraft,
    _normIdentityInput,
    saveIdentityField,
  } = view;
  return (
    <>
      {(() => {
              const stored = (sub as any).license_disk_info || null;
              const decoded = sub.license_disk_data
                ? decodeLicenseDisk(sub.license_disk_data)
                : null;
              const topPlate = ((sub as any).license_number || "") as string;
              const topVin = (sub.vin || "") as string;
              const topEngine = ((sub as any).engine_number || "") as string;
              const topColour = (sub.colour || "") as string;
              const pick = (
                ...vals: Array<string | undefined | null>
              ): string | undefined => {
                for (const v of vals) {
                  const s = (v ?? "").toString().trim();
                  if (s && s.toUpperCase() !== "TBC") return s;
                }
                return undefined;
              };
              const rows: [string, string | undefined, boolean][] = [
                [
                  "Licence No",
                  pick(
                    topPlate,
                    stored?.licenseNumber,
                    stored?.licenceNo,
                    decoded?.licenceNo,
                  ),
                  true,
                ],
                [
                  "Register No",
                  pick(
                    stored?.registerNumber,
                    stored?.vehicleRegisterNo,
                    decoded?.vehicleRegisterNo,
                  ),
                  true,
                ],
                [
                  "Make",
                  pick(stored?.make, decoded?.make, sub.make_name),
                  false,
                ],
                [
                  "Model",
                  pick(stored?.model, decoded?.model, sub.model_name),
                  false,
                ],
                [
                  "Colour",
                  pick(stored?.colour, decoded?.colour, topColour),
                  false,
                ],
                [
                  "Description",
                  pick(stored?.vehicleDescription, decoded?.vehicleDescription),
                  false,
                ],
                ["VIN", pick(topVin, stored?.vin, decoded?.vin), true],
                [
                  "Engine No",
                  pick(topEngine, stored?.engineNo, decoded?.engineNo),
                  true,
                ],
                [
                  "Date of Test",
                  pick(stored?.dateOfTest, decoded?.dateOfTest),
                  false,
                ],
                [
                  "Expires",
                  pick(stored?.expiryDate, decoded?.expiryDate),
                  false,
                ],
                [
                  "Disc No",
                  pick(stored?.licenceDiscNo, decoded?.licenceDiscNo),
                  true,
                ],
              ];
              const show = rows.filter(([, v]) => !!v);
              // Identify which of the three editable fields is empty.
              // "TBC" counts as empty — it's the submit-flow placeholder.
              const _isEmpty = (v: unknown): boolean => {
                const s = (v ?? "").toString().trim();
                return !s || s.toUpperCase() === "TBC";
              };
              const vinEmpty = _isEmpty((sub as any).vin);
              const engineEmpty = _isEmpty((sub as any).engine_number);
              const plateEmpty = _isEmpty(
                (sub as any).license_number ||
                  (stored?.licenseNumber ?? "") ||
                  (stored?.licenceNo ?? ""),
              );
              const hasEditableMissing =
                canEditIdentity && (vinEmpty || engineEmpty || plateEmpty);
              if (show.length === 0 && !hasEditableMissing) return null;
              return (
                <View style={webStyles.card} testID="web-vehicle-identity">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="key-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Identity & Licence
                      </Text>
                    </View>
                  </View>
                  {hasEditableMissing ? (
                    <View
                      style={webStyles.identityEditWrap}
                      testID="web-vehicle-identity-edit"
                    >
                      <Text style={webStyles.identityEditHint}>
                        Fill any missing identity values below. Fields are
                        locked once saved.
                      </Text>
                      {([
                        {
                          field: "vin" as const,
                          label: "VIN",
                          placeholder: "17 chars, no I / O / Q",
                          maxLength: 17,
                        },
                        {
                          field: "engine_number" as const,
                          label: "Engine No",
                          placeholder: "e.g. CVM020728",
                          maxLength: 32,
                        },
                        {
                          field: "license_number" as const,
                          label: "Plate",
                          placeholder: "e.g. MJ29KMGP",
                          maxLength: 16,
                        },
                      ])
                        .filter(
                          (r) =>
                            (r.field === "vin" && vinEmpty) ||
                            (r.field === "engine_number" && engineEmpty) ||
                            (r.field === "license_number" && plateEmpty),
                        )
                        .map((r) => {
                          const saving = identitySaving[r.field];
                          const err = identityError[r.field];
                          const draft = identityDraft[r.field];
                          const valid = _identityValid(r.field, draft);
                          return (
                            <View key={r.field} style={webStyles.identityEditRow}>
                              <Text style={webStyles.identityEditLabel}>
                                {r.label}
                              </Text>
                              <TextInput
                                testID={`web-vehicle-identity-edit-${r.field}`}
                                value={draft}
                                onChangeText={(t) =>
                                  setIdentityDraft((d) => ({
                                    ...d,
                                    [r.field]: _normIdentityInput(t),
                                  }))
                                }
                                placeholder={r.placeholder}
                                placeholderTextColor="#60636a"
                                maxLength={r.maxLength}
                                autoCapitalize="characters"
                                autoCorrect={false}
                                editable={!saving}
                                style={webStyles.identityEditInput}
                              />
                              <Pressable
                                testID={`web-vehicle-identity-save-${r.field}`}
                                onPress={() => saveIdentityField(r.field)}
                                disabled={!valid || saving}
                                style={({ pressed }) => [
                                  webStyles.identityEditSaveBtn,
                                  (!valid || saving) && { opacity: 0.5 },
                                  pressed && { opacity: 0.75 },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`Save ${r.label}`}
                              >
                                {saving ? (
                                  <ActivityIndicator size="small" color="#111111" />
                                ) : (
                                  <Text style={webStyles.identityEditSaveText}>
                                    Save
                                  </Text>
                                )}
                              </Pressable>
                              {err ? (
                                <Text
                                  testID={`web-vehicle-identity-error-${r.field}`}
                                  style={webStyles.identityEditError}
                                >
                                  {err}
                                </Text>
                              ) : null}
                            </View>
                          );
                        })}
                    </View>
                  ) : null}
                  {show.length > 0 ? (
                    <>
                      <Text
                        style={[
                          webStyles.subSectionTitle,
                          // Inline override: webStyles.subSectionTitle
                          // forces uppercase via `textTransform`;
                          // native uses title case here. Preserve the
                          // shared style's typography (size, weight,
                          // colour, letter-spacing) and only disable
                          // the uppercase transform for this instance
                          // so it reads exactly as native: "License
                          // Disk Data".
                          { textTransform: "none" },
                        ]}
                      >
                        License Disk Data
                      </Text>
                      <View style={webStyles.kvGrid}>
                        {show.map(([k, v, mono]) => (
                          <View key={k} style={webStyles.kv}>
                            <Text style={webStyles.kvLabel}>{k}</Text>
                            <Text
                              style={[
                                webStyles.kvValue,
                                mono ? { fontFamily: fonts.mono } : null,
                              ]}
                            >
                              {v}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </>
                  ) : null}
                </View>
              );
            })()}
    </>
  );
}
