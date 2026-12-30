import { QUEUE_SCOPE } from "../../submissions/queueCounts";
import { View, Text, Platform } from "react-native";
import { VideoView } from "expo-video";
import TradeAppWordmark from "@/src/components/TradeAppWordmark";
import AppIconTile from "@/src/components/home/AppIconTile";
import type { HomeScreenVM } from "@/src/features/home/useHomeScreen";

/** Hero, greeting and quick actions (phone). */
export function HomeHeroAndActions({ view }: { view: HomeScreenVM }) {
  const {
    firstName,
    router,
    styles,
    isNativeMobile,
    heroPlayer,
    heroEnded,
    quickActions,
    isWide,
    colors,
  } = view;
  return (
    <>
      {/* Welcome header: greets the admin by first name. */}
          <View style={styles.welcomeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.welcomeEyebrow}>
                ADMIN COCKPIT
              </Text>
              <Text style={styles.welcomeTitle} numberOfLines={1}>
                {firstName ? `Welcome ${firstName}` : "Welcome"}
              </Text>
              <Text style={styles.welcomeSub} numberOfLines={2}>
                {view.incomingPartial ? QUEUE_SCOPE : "Manage submissions, dealers and rewards from one place."}
              </Text>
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
                accessibilityLabel="TradeApp"
              />
            </View>
          </View>

          {/* Quick-nav tiles: iOS-inspired app-icon "squircles" (2026-08), so the grid stays clean and reads at a
              glance on both mobile and web. */}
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
                  tint={qa.tint}
                  badge={qa.badge}
                  onPress={() => router.push(qa.to as never)}
                  colors={colors}
                  testID={`app-icon-tile-${qa.key}`}
                />
              </View>
            ))}
          </View>
          <Text style={styles.welcomeSub}>
            Billing, notifications, operations and the other sections are on a computer.
          </Text>
    </>
  );
}
