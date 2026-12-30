import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlipTile } from "@/src/features/home/FlipTiles";
import type { HomeScreenVM } from "@/src/features/home/useHomeScreen";

/** Rewards tile and the remaining tiles (phone). */
export function HomeRewardsAndMore({ view }: { view: HomeScreenVM }) {
  const {
    styles,
    isNativeMobile,
    isWide,
    colors,
    tilesForGrid,
    tradeTile,
  } = view;
  return (
    <>
      {!isNativeMobile ? (
            <View style={styles.cardsWrap}>
              {tilesForGrid.map((t) => (
                <View
                  key={t.key}
                  style={[
                    styles.tileCol,
                    // Hero tiles get their own full-width layout so the
                    // 2:1 cinematic images can breathe — a tile jammed
                    // into a 1/3 grid cell crops off the right-hand
                    // product-mock preview.
                    t.heroes ? styles.tileColHero : null,
                  ]}
                >
                  <FlipTile
                    tile={t}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={0}
                  />
                </View>
              ))}
            </View>
          ) : null}

          {isWide && tradeTile ? (
            <View style={styles.heroAdRow}>
              <View style={styles.heroAdLeftCol}>
                <FlipTile tile={tradeTile} styles={styles} colors={colors}
                  autoRotateMs={0} outerStyle={styles.heroAdTileOuter} />
              </View>
            </View>
          ) : null}

          {/* Flip-tile usage hint — references the "Tap any card to
              flip through" interaction, which is gone on native after
              the Feb 2026 refresh. Narrow web + wide web still render
              the flip tiles, so the hint stays visible there. */}
          {!isNativeMobile ? (
            <View style={styles.hintRow}>
              <Ionicons name="finger-print-outline" size={14} color={colors.textSecondary} />
              <Text style={styles.hintText}>Tap any card to flip through — one point at a time.</Text>
            </View>
          ) : null}
    </>
  );
}
