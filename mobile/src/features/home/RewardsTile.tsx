import { useCallback } from "react";
import { Pressable } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import Animated, { useSharedValue, useAnimatedStyle, withTiming, withSequence, runOnJS, Easing } from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { type Palette } from "@/src/theme/ThemeContext";
import { makeStyles } from "@/src/features/home/styles";

// ---------------------------------------------------------------------------
// NavFlipTile — quick-navigation tile with a brief flip animation on tap
// before navigating. Renders an icon chip, label, hint, and an "Open →"
// caret. Used above the marketing tiles on the home page as a portal
// into secondary sections (Billing, History, Rewards, Give Cover, etc.)
// so the bottom tab bar can stay lean.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// TakealotRewardsTile — co-branded Rewards tile matching the app's dark
// theme.
//
// Redesigned 2026-08-10: the tile now surfaces the dealer's live points
// balance + a progress bar toward their next voucher, and gives the
// Takealot logo a much more prominent stage (a full-width branded chip
// at the bottom, not a "powered by" footer footnote). This turns the
// tile from a static landing card into a glanceable rewards HUD.
// ---------------------------------------------------------------------------
export type RewardsSummary = {
  balance: number;
  points_to_next_voucher: number;
  points_per_voucher: number;
  voucher_value_zar: number;
  voucher_provider: string;
  can_redeem: boolean;
};

export function TakealotRewardsTile({
  onNavigate,
  styles,
  colors,
  rewards,
}: {
  onNavigate: () => void;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  rewards: RewardsSummary | null;
}) {
  const rot = useSharedValue(0);
  const scale = useSharedValue(1);
  const faceStyle = useAnimatedStyle(() => ({
    transform: [
      { perspective: 900 },
      { rotateY: `${rot.value * 180}deg` },
      { scale: scale.value },
    ],
  }));
  const onTap = useCallback(() => {
    rot.value = withSequence(
      withTiming(0.5, { duration: 140, easing: Easing.in(Easing.cubic) }, () => {
        runOnJS(onNavigate)();
      }),
      withTiming(0, { duration: 300, easing: Easing.out(Easing.cubic) }),
    );
    scale.value = withSequence(
      withTiming(0.96, { duration: 140 }),
      withTiming(1, { duration: 300 }),
    );
  }, [rot, scale, onNavigate]);

  // Same orange tint as the original Rewards nav tile — keeps the tile
  // visually consistent with its sibling NavFlipTiles (Get Cover ·
  // Billing · History) which all use tint-coloured icon chips.
  const tint = "#F97316";

  // Progress toward the next voucher (0..1). If rewards haven't loaded
  // yet or the balance is already past a voucher threshold, we clamp to
  // sensible bounds so the bar never looks broken.
  const perVoucher = rewards?.points_per_voucher || 50;
  const balance = rewards?.balance ?? 0;
  const toNext = rewards?.points_to_next_voucher ?? perVoucher;
  const progressPointsInCurrentCycle = Math.max(0, perVoucher - toNext);
  const progress = rewards
    ? Math.max(0, Math.min(1, progressPointsInCurrentCycle / perVoucher))
    : 0;
  const voucherR = rewards?.voucher_value_zar ?? 500;
  const canRedeem = !!rewards?.can_redeem;

  return (
    <Pressable
      onPress={onTap}
      accessibilityRole="button"
      accessibilityLabel={
        rewards
          ? `TradeAPP Rewards. ${balance} points. ${toNext} points until your next R${voucherR} Takealot voucher.`
          : "TradeAPP Rewards, powered by takealot.com"
      }
      testID="rewards-takealot-tile"
      style={({ pressed }) => [{ opacity: pressed ? 0.92 : 1 }]}
    >
      <Animated.View
        style={[
          styles.quickCard,
          { borderColor: tint + "44" },
          faceStyle,
        ]}
      >
        {/* Same 56dp orange icon chip as the original Rewards NavFlip
            tile — keeps the tile visually consistent with its row-
            mates (Get Cover / Billing / History). */}
        <View
          style={[
            styles.quickIconChip,
            { backgroundColor: tint + "22", borderColor: tint + "66" },
          ]}
        >
          <Ionicons name="gift" size={26} color={tint} />
        </View>

        {/* Tile label — same size/weight as sibling NavFlipTiles. */}
        <Text style={[styles.quickCardLabel, { color: colors.text }]}>Rewards</Text>

        {/* Live balance row — replaces the usual "hint" line with a
            hero data point. Reads as "6 pts" in the tile's tint colour
            so the number pops without breaking the tile's look. */}
        <View style={styles.rewardsBalanceRow}>
          <Text style={[styles.rewardsBalanceNum, { color: tint }]}>
            {rewards ? balance : "—"}
          </Text>
          <Text style={[styles.rewardsBalanceUnit, { color: colors.textSecondary }]}>pts</Text>
        </View>

        {/* Progress bar toward the next voucher — thin tinted fill on
            the theme border colour so it feels of-a-piece with the
            tile rather than shouting. */}
        <View style={[styles.rewardsProgressTrack, { backgroundColor: colors.border }]}>
          <View
            style={[
              styles.rewardsProgressFill,
              { width: `${Math.round(progress * 100)}%`, backgroundColor: tint },
            ]}
          />
        </View>

        {/* Live sub-label — mirrors the "hint" line on sibling tiles
            so tile-to-tile alignment stays consistent. */}
        <Text style={styles.rewardsProgressLabel} numberOfLines={2}>
          {rewards
            ? canRedeem
              ? `Ready to redeem for R${voucherR}`
              : `${toNext} pts to next R${voucherR} voucher`
            : "Points, referrals & vouchers"}
        </Text>
      </Animated.View>
    </Pressable>
  );
}
