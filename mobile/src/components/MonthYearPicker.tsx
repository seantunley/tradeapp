import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Animated, View, Text, ScrollView, StyleSheet, Platform, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useDrum } from "@/src/components/wheel/useDrum";
import { popupBackdrop, popupCard } from "@/src/theme/popup";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

type Props = {
  visible: boolean;
  // ISO date string (YYYY-MM-DD) or null
  value: string | null;
  onSelect: (isoDate: string) => void;
  onClose: () => void;
  // Oldest allowed year (defaults to current - 25)
  minYear?: number;
  // Newest allowed year (defaults to current)
  maxYear?: number;
  title?: string;
};

const ITEM_HEIGHT = 44;
const VISIBLE_COUNT = 5; // odd number so one row is centered
const PICKER_HEIGHT = ITEM_HEIGHT * VISIBLE_COUNT;

const SETTLE_MS = 130; // no scroll for this long: the wheel has stopped
// On the web the rows stop at the centre by CSS; snapToInterval does nothing there.
const SNAP = Platform.OS === "web" ? ({ scrollSnapType: "y mandatory", overscrollBehavior: "contain" } as object) : null;
const SNAP_ROW = Platform.OS === "web" ? ({ scrollSnapAlign: "center" } as object) : null;

/** One wheel's position, read from every scroll: a browser never reports that a turn has ended (onMomentumScrollEnd), so
 *  waiting for that kept the old month and year (#1499). A tapped row counts at once, while the wheel still turns to it. */
function useWheel(count: number) {
  const list = useRef<ScrollView | null>(null);
  const attach = useCallback((node: ScrollView | null) => { list.current = node; }, []);
  const [index, setIndex] = useState(0);
  const y = useRef(0);
  const tapped = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const landed = useCallback(() => tapped.current ?? clamp(Math.round(y.current / ITEM_HEIGHT), 0, count - 1), [count]);
  const settle = useCallback(() => { tapped.current = null; setIndex(landed()); }, [landed]);
  const turned = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    y.current = e.nativeEvent.contentOffset.y;
    clearTimeout(timer.current);
    timer.current = setTimeout(settle, SETTLE_MS);
  }, [settle]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const drum = useDrum(ITEM_HEIGHT, count, turned);
  const scrollTo = (i: number, animated: boolean) => list.current?.scrollTo({ y: i * ITEM_HEIGHT, animated });
  return {
    attach, index, setIndex, drum, landed,
    /** Where the wheel stands when the sheet opens, before its list has laid out. */
    start: (i: number) => { y.current = i * ITEM_HEIGHT; tapped.current = null; drum.sync(y.current); },
    scrollTo,
    tap: (i: number) => {
      if (Math.abs(y.current - i * ITEM_HEIGHT) > 1) tapped.current = i;
      setIndex(i);
      scrollTo(i, true);
    },
  };
}

function Wheel({ wheel, rows, mono, styles, testID }: {
  wheel: ReturnType<typeof useWheel>; rows: (string | number)[]; mono?: boolean; styles: ReturnType<typeof makeStyles>; testID: string;
}) {
  const { attach, drum, index, tap } = wheel;
  return (
    <View style={styles.wheel}>
      <Animated.ScrollView
        ref={attach as any}
        testID={testID}
        onScroll={drum.onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        snapToInterval={ITEM_HEIGHT}
        decelerationRate="fast"
        bounces={false}
        style={SNAP}
        contentContainerStyle={{ paddingVertical: (PICKER_HEIGHT - ITEM_HEIGHT) / 2 }}
      >
        {rows.map((row, i) => (
          <TouchableOpacity key={row} activeOpacity={0.6} onPress={() => tap(i)} style={[styles.item, SNAP_ROW]}>
            <Animated.View style={drum.rowStyle(i)}>
              <Text style={[styles.itemText, mono && styles.itemTextMono, i === index ? styles.itemTextActive : styles.itemTextDim]}>
                {row}
              </Text>
            </Animated.View>
          </TouchableOpacity>
        ))}
      </Animated.ScrollView>
    </View>
  );
}

// Two-column iOS-style scroll picker: month on the left, year on the right.
// Snaps to the selected row and always returns a well-formed ISO date
// (defaults day to 01 since the app only needs month+year granularity).
export default function MonthYearPicker({
  visible,
  value,
  onSelect,
  onClose,
  minYear,
  maxYear,
  title = "Last Service Date",
}: Props) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const nowYear = new Date().getFullYear();
  const yMin = minYear ?? nowYear - 25;
  const yMax = maxYear ?? nowYear;
  const years: number[] = [];
  for (let y = yMax; y >= yMin; y--) years.push(y);

  const month = useWheel(12);
  const year = useWheel(years.length);

  // Where the wheels start when the modal opens: the current value, else this month.
  const openAt = () => {
    const parsedNow = parseIso(value);
    const yi = years.indexOf(parsedNow?.year ?? nowYear);
    return { m: parsedNow?.month ?? new Date().getMonth(), yi: yi >= 0 ? yi : 0 };
  };
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      const { m, yi } = openAt();
      month.setIndex(m);
      year.setIndex(yi);
    }
  }
  // Scroll the wheels there once the ScrollViews have laid out.
  useEffect(() => {
    if (!visible) return;
    const { m, yi } = openAt();
    month.start(m);
    year.start(yi);
    const t = setTimeout(() => {
      month.scrollTo(m, false);
      year.scrollTo(yi, false);
    }, 30);
    return () => clearTimeout(t);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleConfirm = () => {
    const yr = years[year.landed()] ?? nowYear;
    const mm = String(month.landed() + 1).padStart(2, "0");
    onSelect(`${yr}-${mm}-01`);
    onClose();
  };

  return (
    <PopupModal visible={visible} transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <TouchableOpacity onPress={onClose} testID="monthyear-close">
              <Text style={styles.cancel}>Cancel</Text>
            </TouchableOpacity>
            <Text style={styles.title}>{title}</Text>
            <TouchableOpacity onPress={handleConfirm} testID="monthyear-confirm">
              <Text style={styles.done}>Done</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.wheels}>
            {/* Highlight bar behind both wheels */}
            <View style={styles.selectionBar} />

            <Wheel wheel={month} rows={MONTHS} styles={styles} testID="monthyear-month" />
            <Wheel wheel={year} rows={years} mono styles={styles} testID="monthyear-year" />
          </View>

          <TouchableOpacity
            style={styles.tbcBtn}
            onPress={() => {
              onSelect("TBC");
              onClose();
            }}
            testID="monthyear-tbc"
          >
            <Ionicons name="help-circle-outline" size={14} color={colors.textSecondary} />
            <Text style={styles.tbcText}>Mark as TBC (unknown)</Text>
          </TouchableOpacity>
        </View>
      </View>
    </PopupModal>
  );
}

function parseIso(v: string | null): { month: number; year: number } | null {
  if (!v || v === "TBC") return null;
  const m = /^(\d{4})-(\d{2})/.exec(v);
  if (!m) return null;
  return { year: parseInt(m[1], 10), month: parseInt(m[2], 10) - 1 };
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export function formatIsoMonthYear(v: string | null | undefined): string {
  if (!v || v === "TBC") return "";
  const p = parseIso(v);
  if (!p) return v;
  return `${MONTHS[p.month]} ${p.year}`;
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  backdrop: { ...popupBackdrop },
  sheet: {
    ...popupCard(colors),
    paddingBottom: spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: { color: colors.text, fontSize: 15, fontWeight: "700", letterSpacing: 0.3 },
  cancel: { color: colors.textSecondary, fontSize: 15, fontWeight: "500" },
  done: { color: colors.primary, fontSize: 15, fontWeight: "800" },
  wheels: {
    flexDirection: "row",
    height: PICKER_HEIGHT,
    position: "relative",
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  wheel: { flex: 1 },
  selectionBar: {
    position: "absolute",
    left: spacing.md,
    right: spacing.md,
    top: (PICKER_HEIGHT - ITEM_HEIGHT) / 2,
    height: ITEM_HEIGHT,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: "rgba(255,255,255,0.03)",
    pointerEvents: "none",
  },
  item: { height: ITEM_HEIGHT, alignItems: "center", justifyContent: "center" },
  itemText: { fontSize: 18, textAlign: "center" },
  itemTextActive: { color: colors.text, fontWeight: "800" },
  itemTextDim: { color: colors.textDisabled, fontWeight: "500" },
  itemTextMono: { fontFamily: fonts.mono, letterSpacing: 0.5 },
  tbcBtn: {
    marginTop: spacing.sm,
    marginHorizontal: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    borderRadius: radius.sm,
  },
  tbcText: { color: colors.textSecondary, fontSize: 13, letterSpacing: 0.2 },
});
