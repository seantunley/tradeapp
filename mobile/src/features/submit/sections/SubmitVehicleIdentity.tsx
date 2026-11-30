import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

/** Licence-disc scan and the make, model, year and derivative picker. */
export function SubmitVehicleIdentity({ view }: { view: SubmitVehicleVM }) {
  const {
    styles,
    colour,
    loadedDraftId,
    resubmitFromId,
    licenseDiskInfo,
    router,
    openWheel,
    colors,
    resubmitFromRef,
    resubmitLoading,
    drafts,
    draftsLoading,
    openDraft,
    deleteDraft,
    licenseDisk,
    scannedIdentity,
    Field,
  } = view;
  return (
    <>
      {/* Edit & Re-submit banner — surfaces which submission is being
              replaced and reminds the dealer that the original will be
              retracted on submit, and that a fresh R50 will be invoiced
              once TradeAPP prices the new version. */}
          {resubmitFromId ? (
            <View style={styles.resubmitBanner} testID="resubmit-banner">
              <View style={styles.resubmitBannerIcon}>
                <Ionicons name="refresh" size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.resubmitBannerTitle}>
                  Re-submitting {resubmitFromRef || "valuation"}
                </Text>
                <Text style={styles.resubmitBannerSub}>
                  {resubmitLoading
                    ? "Loading original details…"
                    : "The original will be retracted on submit. R50 applies once TradeAPP prices the new version."}
                </Text>
              </View>
            </View>
          ) : null}
          {/* Inline drafts — dealers can resume any in-progress submission
              directly from the top of the Submit screen. Hidden when the
              user is already editing a draft (no need to switch mid-edit)
              or when the list is empty. */}
          {!loadedDraftId && drafts.length > 0 ? (
            <View style={styles.inlineDraftsCard} testID="submit-inline-drafts">
              <View style={styles.inlineDraftsHeader}>
                <View style={styles.inlineDraftsBadge}>
                  <Ionicons name="bookmark-outline" size={14} color={colors.onPrimary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inlineDraftsTitle}>PICK UP WHERE YOU LEFT OFF</Text>
                  <Text style={styles.inlineDraftsSub}>
                    {drafts.length} saved draft{drafts.length === 1 ? "" : "s"}
                  </Text>
                </View>
                {draftsLoading ? <ActivityIndicator size="small" color={colors.text} /> : null}
              </View>
              <View style={styles.inlineDraftsList}>
                {drafts.slice(0, 5).map((d) => (
                  <View key={d.id} style={styles.inlineDraftRow} testID={`inline-draft-${d.id}`}>
                    <TouchableOpacity
                      style={{ flex: 1 }}
                      onPress={() => openDraft(d.id)}
                      testID={`inline-draft-open-${d.id}`}
                    >
                      <Text style={styles.inlineDraftLabel} numberOfLines={1}>
                        {d.label || "Untitled draft"}
                      </Text>
                      <Text style={styles.inlineDraftMeta}>
                        Updated {d.updated_at ? new Date(d.updated_at).toLocaleString() : "recently"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.inlineDraftDelete}
                      onPress={() => deleteDraft(d.id)}
                      testID={`inline-draft-delete-${d.id}`}
                      accessibilityLabel="Delete draft"
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                ))}
                {drafts.length > 5 ? (
                  <Text style={styles.inlineDraftsMore}>+ {drafts.length - 5} more in History</Text>
                ) : null}
              </View>
            </View>
          ) : null}

          <Text style={styles.sectionTitle}>IDENTITY</Text>
          <TouchableOpacity testID="scan-license-disk-button" style={styles.scanBtn} onPress={() => router.push({ pathname: "/(app)/scan", params: { returnPath: "submit" } } as any)}>
            <Ionicons name="barcode-outline" size={22} color={colors.text} />
            <View style={{ flex: 1 }}>
              <Text style={styles.scanText}>{licenseDisk ? (scannedIdentity ? "License Disc Decoded" : "Scanned") : "Scan License Disc (optional)"}</Text>
              {licenseDisk && <Text style={styles.scanHint}>Tap to re-scan</Text>}
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          {scannedIdentity && licenseDiskInfo ? (
            <View style={styles.diskInfo}>
              {/* Field 1 — Registration / NUMBER PLATE (printed on the
                  physical disc as "Licence no. / Lisensienr." e.g.
                  JS38YRGP). This is the alphanumeric plate and the
                  value TransUnion queries on. The barcode parser
                  exposes it as `licenseNumber`; older client scans
                  used `licenceNo` as an alias. */}
              {(licenseDiskInfo.licenseNumber || licenseDiskInfo.licenceNo) ? (
                <Text style={styles.diskLine}>
                  Registration: <Text style={styles.diskMono}>{licenseDiskInfo.licenseNumber || licenseDiskInfo.licenceNo}</Text>
                </Text>
              ) : null}
              {/* Field 2 — VIN */}
              {licenseDiskInfo.vin ? (
                <Text style={styles.diskLine}>VIN: <Text style={styles.diskMono}>{licenseDiskInfo.vin}</Text></Text>
              ) : null}
              {/* Field 3 — Engine Number */}
              {licenseDiskInfo.engineNo ? (
                <Text style={styles.diskLine}>Engine Number: <Text style={styles.diskMono}>{licenseDiskInfo.engineNo}</Text></Text>
              ) : null}
              {/* Field 4 — Register / Control No. (printed on the
                  physical disc as "Veh. register no. / Vrt.registernr."
                  e.g. CFV481X). This is an eNaTIS administrative
                  tracking number — NOT the plate. Shown as a muted
                  secondary line to prevent dealers from confusing it
                  with the Registration above. */}
              {(licenseDiskInfo.registerNumber || licenseDiskInfo.vehicleRegisterNo || licenseDiskInfo.registration) ? (
                <Text style={[styles.diskLine, styles.diskLineMuted]}>
                  Register / Control No.: <Text style={styles.diskMono}>{licenseDiskInfo.registerNumber || licenseDiskInfo.vehicleRegisterNo || licenseDiskInfo.registration}</Text>
                </Text>
              ) : null}
              {/* Field 5 — Make (title-cased for display) */}
              {licenseDiskInfo.make ? (
                <Text style={styles.diskLine}>Make: <Text style={styles.diskMono}>{licenseDiskInfo.make}</Text></Text>
              ) : null}
              {/* Field 6 — License Disk Expiry */}
              {licenseDiskInfo.expiryDate ? (
                <Text style={styles.diskLine}>
                  License Disk Expiry: <Text style={styles.diskMono}>{licenseDiskInfo.expiryDate}</Text>
                </Text>
              ) : null}
              {/* Colour editability hint — still useful because colour is
                  the one disc field that stays user-editable via the
                  picker below. */}
              {licenseDiskInfo.colour ? (
                <Text style={styles.diskLine}>
                  Colour: <Text style={styles.diskMono}>{licenseDiskInfo.colour}</Text>
                  <Text style={styles.diskHint}> · editable below</Text>
                </Text>
              ) : (
                <Text style={styles.diskLine}>
                  <Text style={styles.diskHint}>Colour not detected on disc — please pick below.</Text>
                </Text>
              )}
            </View>
          ) : null}
          {/* Colour picker is always available. If the scan decoded a colour it
              pre-fills automatically, but the dealer can still override here
              in case the disc has an outdated or unusual entry. */}
          <Field
            label="Colour"
            value={colour}
            hint={licenseDiskInfo?.colour ? "Change colour" : "Choose colour"}
            onPress={() => openWheel("colour")}
            testID="pick-colour"
          />
          {!scannedIdentity ? (
            <View style={styles.tbcRow}>
              <Text style={styles.tbcLabel}>VIN & Engine will default to <Text style={styles.tbcHl}>TBC</Text> until scanned.</Text>
            </View>
          ) : null}
    </>
  );
}
