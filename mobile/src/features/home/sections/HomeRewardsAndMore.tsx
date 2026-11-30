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
    adsTile,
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
                    autoRotateMs={t.key === "ads" ? 5000 : 0}
                  />
                </View>
              ))}
            </View>
          ) : null}

          {/* Wide-screen only: Trade heroes tile + Advertising tile
              side-by-side in ONE row. Both share the same total width
              as every other section on the page (welcome header, hero
              logo panel, app-icon row, live cover-value banner) so the
              layout reads as a coherent centred column. On phones the
              two tiles fall through the flip-tile grid above (stacked
              full-width) so this row is wide-only.
              The heroes tile keeps a wider column (58%) than ads (42%)
              because the baked-in 2:1 cinematic images carry marketing
              copy on the left AND a UI preview mock on the right — a
              50/50 split cropped the mock. Both tiles are the SAME
              vertical height so the row reads as balanced. */}
          {isWide && (tradeTile || adsTile) ? (
            <View style={styles.heroAdRow}>
              {tradeTile ? (
                <View style={styles.heroAdLeftCol}>
                  <FlipTile
                    tile={tradeTile}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={0}
                    outerStyle={styles.heroAdTileOuter}
                  />
                </View>
              ) : null}
              {adsTile ? (
                <View style={styles.heroAdRightCol}>
                  <FlipTile
                    tile={adsTile}
                    styles={styles}
                    colors={colors}
                    autoRotateMs={5000}
                    outerStyle={styles.heroAdTileOuter}
                  />
                </View>
              ) : null}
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
