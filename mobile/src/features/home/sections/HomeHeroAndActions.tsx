import { QUEUE_SCOPE } from "../../submissions/queueCounts";
import { View, Text, Platform } from "react-native";
import { VideoView } from "expo-video";
import TradeAppWordmark from "@/src/components/TradeAppWordmark";
import AppIconTile from "@/src/components/home/AppIconTile";
import type { HomeScreenVM } from "@/src/features/home/useHomeScreen";

/** Hero, greeting and quick actions (phone). */
export function HomeHeroAndActions({ view }: { view: HomeScreenVM }) {
  const {
    rewards,
    firstName,
    dealershipName,
    handleGuardedNavigate,
    router,
    styles,
    isNativeMobile,
    NATIVE_PALETTE,
    isAdmin,
    heroPlayer,
    heroEnded,
    quickActions,
    isWide,
    colors,
  } = view;
  return (
    <>
      {/* Welcome header — greets the user by first name + dealership
              (Aug 2026 client request). Sub-copy removed per same
              request; the dealership name below the greeting grounds
              the page contextually. */}
          <View style={styles.welcomeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.welcomeEyebrow}>
                {isAdmin ? "ADMIN COCKPIT" : "DEALER PORTAL"}
              </Text>
              <Text style={styles.welcomeTitle} numberOfLines={1}>
                {firstName ? `Welcome ${firstName}` : "Welcome"}
              </Text>
              {!isAdmin && dealershipName ? (
                <Text style={styles.welcomeSub} numberOfLines={2}>
                  from {dealershipName}
                </Text>
              ) : isAdmin ? (
                <Text style={styles.welcomeSub} numberOfLines={2}>
                  {view.incomingPartial ? QUEUE_SCOPE : "Manage submissions, dealers and rewards from one place."}
                </Text>
              ) : null}
            </View>
          </View>

          {/* Hero panel — capped height on wide screens so it stops
              swallowing the whole viewport, and full-bleed 16:9 on
              phones.
              Feb 2027 — client asked for the video to play on web too
              (previously we rendered a static text lockup). The
              same expo-video pipeline now drives all platforms; the
              only web-specific override is a shorter max-height so
              the hero doesn't dominate the browser viewport, and a
              tighter maxWidth so the panel stays visually contained.
              */}
          <View>
            <View
              style={[
                styles.heroWrap,
                Platform.OS === "web" && styles.heroWrapWeb,
                // Native-only (Feb 2026): the stock 16:9 hero panel
                // on a 390 px phone is ~220 px tall — way too much
                // dead space above/below the 72 px wordmark. Pin to
                // a fixed 150 px height so the mark reads prominent
                // without the excessive letterbox gaps Dave called out.
                isNativeMobile && {
                  height: 150,
                  aspectRatio: undefined as any,
                  maxHeight: undefined,
                },
              ]}
            >
              {/* Layer order (back → front):
                    1. Pure-text wordmark — always visible, pixel-perfect
                       at every viewport size, no PNG artefacts.
                    2. Cinematic video — plays over the top; hidden once
                       playback hits the 7.5s freeze mark so the final
                       state is the crisp wordmark from layer 1. */}
              <View style={styles.heroLogoBase} pointerEvents="none">
                <TradeAppWordmark size={72} />
              </View>
              <VideoView
                player={heroPlayer}
                style={[styles.hero, heroEnded && styles.heroHidden]}
                contentFit="cover"
                nativeControls={false}
                fullscreenOptions={{ enable: false }}
                allowsPictureInPicture={false}
                accessibilityLabel="TradeAPP"
              />
            </View>
          </View>

          {/* Quick-nav tiles — the primary secondary-destinations
              (Billing, History, Rewards, Dealers, Kredo, Give Cover…).
              Redesigned 2026-08 as iOS-inspired app-icon "squircles" so
              the grid stays clean on both mobile and web and reads at
              a glance. Rewards uses the same app-icon look, with the
              live points balance surfaced as the icon badge. */}
          <View style={styles.appIconGrid}>
            {quickActions.map((qa) => (
              <View
                key={qa.key}
                style={isWide ? styles.appIconCellWide : styles.appIconCell}
              >
                <AppIconTile
                  label={qa.label}
                  hint={qa.hint}
                  icon={qa.icon}
                  iconLib={qa.iconLib}
                  tint={
                    // Native-only visual refresh (Dave Feb 2026):
                    //   • Get Cover  → pure white tile, charcoal glyph
                    //   • Give Cover → silver tile, charcoal glyph
                    //   • Every other dealer tile stays on the shared
                    //     monochrome charcoal tint (TILE_TINT_MONO).
                    // Narrow web + admin cockpit keep their original
                    // tint untouched because `isNativeMobile` is false
                    // on web.
                    isNativeMobile && qa.key === "get-cover"
                      ? "#FFFFFF"
                      : isNativeMobile && qa.key === "cover"
                        ? NATIVE_PALETTE.silver
                        : qa.tint
                  }
                  iconColor={
                    isNativeMobile &&
                    (qa.key === "get-cover" || qa.key === "cover")
                      ? NATIVE_PALETTE.card
                      : undefined
                  }
                  badge={
                    qa.key === "rewards" && rewards?.balance
                      ? String(rewards.balance)
                      : qa.badge
                  }
                  onPress={() => {
                    // Suspension guard: Get Cover (submit valuations)
                    // and Give Cover (place cover offers) both require
                    // an active account. Other tiles are informational
                    // (Billing, History, Rewards…) and remain open.
                    if (qa.key === "get-cover" || qa.key === "cover") {
                      handleGuardedNavigate(qa.to, qa.label);
                      return;
                    }
                    router.push(qa.to as never);
                  }}
                  colors={colors}
                  testID={`app-icon-tile-${qa.key}`}
                />
              </View>
            ))}
          </View>
    </>
  );
}
