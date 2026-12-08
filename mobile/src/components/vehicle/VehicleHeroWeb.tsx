/**
 * VehicleHeroWeb — web-desktop (>=1024px) vehicle detail hero.
 *
 * REVISED Option 1 (Dave handover, Feb 2026). Single shared component
 * for `/vehicle/[id]` in both valuation mode and cover mode (?cover=1).
 * Pure presentation — no new data fields, no API calls, no mutations,
 * no edit affordances. Accessors identical to the pre-refactor inline
 * hero in `/app/mobile/app/(app)/vehicle/[id].tsx` (lines 2456-2664).
 *
 * Guard contract: callers must only mount this inside
 *   Platform.OS === "web" && width >= 1024
 * so native iOS/Android and narrow-web code paths stay untouched.
 */
import { View, Text, Image, StyleSheet } from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import type { Submission } from "@/src/types/vehicle";
import { getMakeIcon } from "@/src/utils/makeIcons";
import { photoUri } from "@/src/utils/vehicle-detail";

type Props = {
  submission: Submission;
};

export default function VehicleHeroWeb({ submission: sub }: Props) {
  // ─── Derived display values ─────────────────────────────────────
  // Line 1: `{YEAR} {MAKE}` — title-cased make. Line 2: full derivative
  // verbatim. Both lines wrap; neither truncates. Falls back gracefully
  // when parts are missing.
  const makePretty = sub.make_name
    ? sub.make_name.charAt(0).toUpperCase() + sub.make_name.slice(1).toLowerCase()
    : "";
  const headingLine1 = [sub.year ? String(sub.year) : "", makePretty]
    .filter(Boolean)
    .join(" ")
    .trim();
  const headingLine2 = (sub.derivative_name || "").trim();

  const submittedWhen = sub.submitted_at ? String(sub.submitted_at).slice(0, 10) : null;
  const submitterInitials = (sub.submitted_by_name || "")
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  // M&M catalogue code — stored sub.mm_code wins; "FREETEXT" sentinel
  // is ignored; falls back to sub.tu_values_mm_code. Omit entirely if
  // neither resolves. Mirrors previous hero logic exactly.
  const mmCode = (() => {
    const stored = sub.mm_code;
    if (stored && String(stored).toUpperCase() !== "FREETEXT") {
      const t = String(stored).trim();
      if (t) return t;
    }
    const tu = sub.tu_values_mm_code;
    if (tu) {
      const t = String(tu).trim();
      if (t) return t;
    }
    return null;
  })();

  // Model year run — same accessor as before.
  const yearRun = (() => {
    const r = sub.variant_manufacture_range;
    if (!r?.min || !r?.max) return null;
    return r.min === r.max ? String(r.min) : `${r.min} – ${r.max}`;
  })();

  // Secondary metadata segments. Preserve existing missing-data
  // handling: segment hides when value absent (NO em-dash injection).
  const metaSegments: Array<{ label: string; value: string }> = [];
  if (sub.colour) metaSegments.push({ label: "Colour", value: sub.colour });
  if (yearRun) metaSegments.push({ label: "Model year run", value: yearRun });
  if (mmCode) metaSegments.push({ label: "M&M code", value: mmCode });

  const _makeIcon = getMakeIcon(sub.make_name);

  // ─── Render ─────────────────────────────────────────────────────
  return (
    <View style={styles.heroCard} testID="web-vehicle-hero-card">
      {/* LEFT — vehicle info (~70%) */}
      <View style={styles.heroLeft} testID="web-vehicle-hero-summary">
        {/* Identity row */}
        <View style={styles.identityRow}>
          <View style={styles.makeTile}>
            {_makeIcon ? (
              <Image
                testID="web-vehicle-hero-makeicon"
                source={_makeIcon}
                style={styles.makeIcon}
                resizeMode="contain"
                accessibilityLabel={sub.make_name ?? undefined}
              />
            ) : (
              <Ionicons name="car-sport-outline" size={44} color="#B5B8BE" />
            )}
          </View>
          <View style={styles.identityText}>
            {headingLine1 ? (
              <Text style={styles.titleYearMake} testID="web-vehicle-hero-title-year-make">
                {headingLine1}
              </Text>
            ) : null}
            {headingLine2 ? (
              <Text style={styles.titleDerivative} testID="web-vehicle-hero-title-derivative">
                {headingLine2}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Specs row: MILEAGE | TRANSMISSION | FUEL TYPE */}
        <View style={styles.specsRow}>
          <View style={styles.specCol}>
            <Ionicons name="speedometer-outline" size={22} color="#F5F5F5" />
            <Text style={styles.specLabel}>MILEAGE</Text>
            <Text style={styles.specValue} testID="web-vehicle-hero-spec-mileage">
              {typeof sub.mileage === "number"
                ? `${sub.mileage.toLocaleString("en-ZA")} km`
                : "—"}
            </Text>
          </View>
          <View style={styles.specDivider} />
          <View style={styles.specCol}>
            <Ionicons name="settings-outline" size={22} color="#F5F5F5" />
            <Text style={styles.specLabel}>TRANSMISSION</Text>
            <Text style={styles.specValue} testID="web-vehicle-hero-spec-transmission">
              {sub.transmission || "—"}
            </Text>
          </View>
          <View style={styles.specDivider} />
          <View style={styles.specCol}>
            <MaterialCommunityIcons name="gas-station" size={22} color="#F5F5F5" />
            <Text style={styles.specLabel}>FUEL TYPE</Text>
            <Text style={styles.specValue} testID="web-vehicle-hero-spec-fuel">
              {sub.fuel_type || "—"}
            </Text>
          </View>
        </View>

        {/* Horizontal divider + secondary metadata */}
        {metaSegments.length > 0 ? (
          <>
            <View style={styles.horizontalDivider} />
            <View style={styles.metaRow} testID="web-vehicle-hero-meta-row">
              {metaSegments.map((seg, i) => (
                <View key={seg.label} style={styles.metaSegment}>
                  {i > 0 ? <Text style={styles.metaDot}>·</Text> : null}
                  <Text style={styles.metaLabel}>{seg.label}:</Text>
                  <Text style={styles.metaValue}>{seg.value}</Text>
                </View>
              ))}
            </View>
          </>
        ) : null}
      </View>

      {/* Vertical divider */}
      <View style={styles.verticalDivider} />

      {/* RIGHT — dealer info (~30%) */}
      <View style={styles.heroRight} testID="web-vehicle-dealer-banner-card">
        <View style={styles.coverFrame}>
          {sub.submitter_cover_photo ? (
            <Image
              source={{ uri: photoUri(sub.submitter_cover_photo) }}
              style={styles.coverImg}
              resizeMode="contain"
            />
          ) : (
            <View style={styles.coverEmpty}>
              <Ionicons name="business-outline" size={28} color="#B5B8BE" />
            </View>
          )}
        </View>
        <View style={styles.dealerRow}>
          <View style={styles.avatarFrame}>
            {sub.submitter_profile_pic ? (
              <Image
                source={{ uri: photoUri(sub.submitter_profile_pic) }}
                style={styles.avatarImg}
                resizeMode="contain"
              />
            ) : (
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarFallbackText}>{submitterInitials || "?"}</Text>
              </View>
            )}
          </View>
          <View style={styles.dealerBody}>
            {sub.submitted_by_name ? (
              <Text style={styles.dealerName} numberOfLines={1}>
                {sub.submitted_by_name}
              </Text>
            ) : null}
            {sub.submitted_by_job_title ? (
              <Text style={styles.dealerRole} numberOfLines={1}>
                {sub.submitted_by_job_title}
              </Text>
            ) : null}
            {sub.company_name ? (
              <View style={styles.dealerCompanyRow}>
                <Ionicons name="business-outline" size={13} color="#B5B8BE" />
                <Text style={styles.dealerCompany} numberOfLines={1}>
                  {sub.company_name}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
        {submittedWhen ? (
          <>
            <View style={styles.hairline} />
            <View style={styles.submittedRow}>
              <Ionicons name="calendar-outline" size={13} color="#B5B8BE" />
              <Text style={styles.submittedText}>Submitted {submittedWhen}</Text>
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 24,
    padding: 24,
    backgroundColor: "#191C20",
    borderWidth: 1,
    borderColor: "#30343A",
    borderRadius: 16,
    flexWrap: "wrap",
  },
  heroLeft: { flex: 1, minWidth: 320, gap: 24 },
  verticalDivider: { width: 1, alignSelf: "stretch", backgroundColor: "#30343A" },
  heroRight: { width: 340, maxWidth: "100%", gap: 14, alignSelf: "flex-start" },

  // Identity row
  identityRow: { flexDirection: "row", alignItems: "center", gap: 20, minWidth: 0 },
  makeTile: {
    width: 108,
    height: 108,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#30343A",
    backgroundColor: "#0D0F11",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  makeIcon: { width: 84, height: 84 },
  identityText: { flex: 1, minWidth: 0, gap: 4 },
  titleYearMake: {
    color: "#FFFFFF",
    fontSize: 38,
    fontWeight: "600",
    letterSpacing: -0.5,
    lineHeight: 44,
  },
  titleDerivative: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "500",
    letterSpacing: -0.3,
    lineHeight: 36,
  },

  // Specs row
  specsRow: { flexDirection: "row", alignItems: "stretch", gap: 20 },
  specCol: { flex: 1, gap: 8, paddingVertical: 4 },
  specDivider: { width: 1, backgroundColor: "#30343A" },
  specLabel: {
    color: "#B5B8BE",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  specValue: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "600",
    letterSpacing: -0.3,
  },

  // Secondary metadata
  horizontalDivider: { height: 1, width: "100%", backgroundColor: "#30343A" },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  metaSegment: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaDot: { color: "#30343A", fontSize: 14, marginHorizontal: 4 },
  metaLabel: { color: "#B5B8BE", fontSize: 13, fontWeight: "500" },
  metaValue: { color: "#FFFFFF", fontSize: 13, fontWeight: "600" },

  // Right pane (preserved from existing)
  coverFrame: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: "#0D0F11",
    borderWidth: 1,
    borderColor: "#30343A",
    borderRadius: 12,
    overflow: "hidden",
  },
  coverImg: { width: "100%", height: "100%" },
  coverEmpty: { flex: 1, alignItems: "center", justifyContent: "center" },
  dealerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatarFrame: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1,
    borderColor: "#30343A",
    backgroundColor: "#0D0F11",
    overflow: "hidden",
    flexShrink: 0,
  },
  avatarImg: { width: "100%", height: "100%" },
  avatarFallback: { flex: 1, alignItems: "center", justifyContent: "center" },
  avatarFallbackText: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  dealerBody: { flex: 1, minWidth: 0, gap: 2 },
  dealerName: { color: "#F5F5F5", fontSize: 16, fontWeight: "700" },
  dealerRole: { color: "#B5B8BE", fontSize: 13, fontWeight: "500" },
  dealerCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  dealerCompany: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  hairline: { height: 1, width: "100%", backgroundColor: "#30343A" },
  submittedRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  submittedText: { color: "#B5B8BE", fontSize: 12, fontWeight: "500" },
});
