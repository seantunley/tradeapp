import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, Image } from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import HeroAdRotator from "@/src/components/web/HeroAdRotator";
import IndustryNewsTicker from "@/src/components/web/IndustryNewsTicker";
import LiveSubmissionsTicker from "@/src/components/web/LiveSubmissionsTicker";
import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";
import { webHomeStyles } from "@/src/features/home/styles";
import type { HomeScreenVM } from "@/src/features/home/useHomeScreen";

/** The home page on wide web for dealers: hero, shortcut tiles and figures. */
export function HomeWeb({ view }: { view: HomeScreenVM }) {
  const {
    firstName,
    dealershipName,
    handleGuardedNavigate,
    activeAds,
    router,
    setTuGuideOpen,
    tuGuideOpen,
    giveCoverBadge,
    shortcutTiles,
  } = view;
  return (
    <View style={webHomeStyles.safe} testID="web-dealer-home">
        <ScrollView
          contentContainerStyle={webHomeStyles.scroll}
          showsVerticalScrollIndicator={false}
        >
          {/* ---------- Welcome row ---------- */}
          {/* Home-only — the global top nav strip (TRADE[APP] + the 5
              native-styled icon tabs) lives in (app)/_layout.tsx now
              so every dealer page gets it. See the lift notes there. */}
          <View style={webHomeStyles.pageMax}>
            <View style={webHomeStyles.welcomeRow} testID="web-welcome-row">
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={webHomeStyles.welcomeTitle}>
                  Welcome back, {firstName || "Dealer"}.
                </Text>
                {dealershipName ? (
                  <Text style={webHomeStyles.welcomeSubtitle}>{dealershipName}</Text>
                ) : null}
              </View>
            </View>

            {/* ---------- Hero row: 2 cards ---------- */}
            <View style={webHomeStyles.heroRow}>
              {/* "Your next deal starts here" module (web-desktop only).
                  Redesigned 25 Oct 2026 — Dave handover:
                  - Heading and supporting line centred and visually
                    de-emphasised so the two buttons dominate the module.
                  - Buttons stack vertically, full-width within the card,
                    Get Cover (white) on top and Give Cover (silver) below.
                  - Leading shield icon and trailing arrow are
                    absolutely positioned at the button's edges so the
                    label stays centred regardless of label length.
                  - Live Give-Cover count is still sourced from
                    `coversAvailable`; the emerald badge sits inline
                    between the label and the trailing arrow via a
                    centred flex row so the label+badge group reads as
                    one centred unit and the badge disappears
                    entirely (no empty gap) when the count is 0.
                  Both onPress handlers, destinations, and the
                  `handleGuardedNavigate` suspension guard are unchanged. */}
              <View
                style={[webHomeStyles.card, webHomeStyles.heroCard]}
                testID="web-hero-your-next-deal"
              >
                <Text style={webHomeStyles.heroHeading}>
                  Your next deal starts here.
                </Text>
                <Text style={webHomeStyles.heroBody}>
                  Get cover for a vehicle or give cover to another dealer.
                </Text>
                <View style={webHomeStyles.heroCtaStack}>
                  <Pressable
                    testID="web-hero-get-cover"
                    onPress={() =>
                      handleGuardedNavigate("/(app)/submit?intent=cover", "Get Cover")
                    }
                    style={({ hovered, pressed }: any) => [
                      webHomeStyles.ctaBtn,
                      webHomeStyles.ctaBtnPrimary,
                      hovered && webHomeStyles.ctaBtnHover,
                      pressed && webHomeStyles.ctaBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Get Cover"
                  >
                    <Ionicons
                      name="shield-outline"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnLeadIcon}
                    />
                    <Text style={webHomeStyles.ctaBtnLabelDark}>GET COVER</Text>
                    <Ionicons
                      name="arrow-forward"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnTrailIcon}
                    />
                  </Pressable>
                  <Pressable
                    testID="web-hero-give-cover"
                    onPress={() =>
                      handleGuardedNavigate("/(app)/cover", "Give Cover")
                    }
                    style={({ hovered, pressed }: any) => [
                      webHomeStyles.ctaBtn,
                      webHomeStyles.ctaBtnSecondary,
                      hovered && webHomeStyles.ctaBtnHover,
                      pressed && webHomeStyles.ctaBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Give Cover"
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnLeadIcon}
                    />
                    <Text style={webHomeStyles.ctaBtnLabelDark}>GIVE COVER</Text>
                    {giveCoverBadge ? (
                      <View
                        style={webHomeStyles.ctaBadge}
                        testID="web-hero-give-cover-badge"
                        pointerEvents="none"
                      >
                        <Text style={webHomeStyles.ctaBadgeText}>
                          {giveCoverBadge > 99 ? "99+" : giveCoverBadge}
                        </Text>
                      </View>
                    ) : null}
                    <Ionicons
                      name="arrow-forward"
                      size={24}
                      color="#111111"
                      style={webHomeStyles.ctaBtnTrailIcon}
                    />
                  </Pressable>
                </View>
              </View>

              {/* Hero-slot ad rotator — replaces the old "Value of Cars
                  Covered" KPI card. Ads come from the admin cockpit
                  (`/api/ads/active`, 10 fixed slots) and crossfade
                  every 8s with pause-on-hover / reduced-motion
                  support. Empty state renders a "Your brand here"
                  placeholder matching the previous bottom-ad fallback.
                  The deal-outcomes KPI is still reachable via the
                  Evaluations shortcut tile → `/deal-outcomes`. */}
              <HeroAdRotator activeAds={activeAds} />
            </View>

            {/* ---------- Shortcut tile row ---------- */}
            <View style={webHomeStyles.tilesRow} testID="web-tiles-row">
              {shortcutTiles.map((t) => (
                <Pressable
                  key={t.key}
                  testID={t.testID}
                  onPress={() => router.push(t.to as never)}
                  style={({ hovered }: any) => [
                    webHomeStyles.card,
                    webHomeStyles.tileCard,
                    hovered && webHomeStyles.cardHover,
                  ]}
                >
                  <View style={webHomeStyles.tileIconBadge}>
                    {t.iconLib === "mci" ? (
                      <MaterialCommunityIcons name={t.icon as any} size={22} color="#F2F2F7" />
                    ) : (
                      <Ionicons name={t.icon as any} size={22} color="#F2F2F7" />
                    )}
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={webHomeStyles.tileLabel}>{t.label}</Text>
                  </View>
                  {t.badge ? (
                    <View style={webHomeStyles.tileBadge}>
                      <Text style={webHomeStyles.tileBadgeText}>
                        {t.badge > 99 ? "99+" : t.badge}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              ))}
            </View>

            {/* ---------- TransUnion Values Guide tile ----------
                Standalone VIN + plate → trade/retail lookup. No
                submission required; every lookup is audited server-
                side in `tu_lookup_log`. Full-width tile below the
                shortcut grid (Dave Feb 2026). Opens TuValuesGuideModal
                (centred overlay on web, fullscreen on native). */}
            <Pressable
              testID="web-tu-values-guide-tile"
              onPress={() => setTuGuideOpen(true)}
              style={({ hovered, pressed }: any) => [
                webHomeStyles.card,
                webHomeStyles.tuGuideTile,
                hovered && webHomeStyles.tuGuideTileHover,
                pressed && { opacity: 0.95 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open TransUnion Values Guide"
            >
              <Image
                source={require("@/assets/vendor-logos/transunion-wordmark.png")}
                style={webHomeStyles.tuGuideWordmark}
                resizeMode="contain"
                accessibilityLabel="TransUnion"
              />
              <Text style={webHomeStyles.tuGuideTitle}>
                TransUnion Values Guide
              </Text>
              <View style={{ flex: 1 }} />
              <Ionicons name="chevron-forward" size={24} color="#F5F5F5" />
            </Pressable>

            {/* ---------- Live Submissions ticker ---------- */}
            {/* Cross-dealer "just now" feed, polled every 60s via
                /api/dealer/recent-submissions-ticker. Collapses to
                nothing when the feed is empty or during the initial
                load, so the home screen reclaims the reserved space.
                See /app/mobile/src/components/web/LiveSubmissionsTicker.tsx. */}
            <LiveSubmissionsTicker />

            {/* ---------- Industry News ticker ---------- */}
            {/* Static report highlights (AutoTrader Jan–Jun 2026).
                Local JSON, no network calls. Component collapses to
                nothing if no items are enabled, so the home screen
                reclaims the reserved space cleanly. See
                /app/mobile/src/components/web/IndustryNewsTicker.tsx. */}
            <IndustryNewsTicker />

            {/* Footer lives in (app)/_layout.tsx now — see lift notes above. */}
          </View>
        </ScrollView>
        <TuValuesGuideModal
          visible={tuGuideOpen}
          onClose={() => setTuGuideOpen(false)}
        />
      </View>
  );
}
