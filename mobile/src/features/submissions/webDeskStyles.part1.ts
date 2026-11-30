import { StyleSheet } from "react-native";

export const webDeskStylesPart1 = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#0C0C0C",
  },
  scroll: {
    paddingHorizontal: 32,
    paddingTop: 24,
    paddingBottom: 64,
    gap: 20,
    maxWidth: 1480,
    width: "100%",
    marginHorizontal: "auto",
  },
  // ─── Header ─────────────────────────────────────────────────────
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 20,
    flexWrap: "wrap",
  },
  title: {
    color: "#F5F5F5",
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 38,
  },
  count: {
    color: "#B9B9B9",
    fontSize: 14,
    fontWeight: "600",
    marginTop: 4,
  },
  subtitle: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
    marginTop: 8,
  },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
  },
  newBtnText: {
    color: "#0C0C0C",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  // ─── Tabs ───────────────────────────────────────────────────────
  tabsRow: {
    flexDirection: "row",
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
    paddingBottom: 0,
    flexWrap: "wrap",
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
    backgroundColor: "transparent",
    marginBottom: -1,
  },
  tabActive: {
    borderBottomColor: "#F5F5F5",
    backgroundColor: "#101010",
  },
  tabLabel: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "700",
  },
  tabLabelActive: {
    color: "#F5F5F5",
  },
  tabCount: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: "#171717",
  },
  tabCountTxt: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
  },
  // ─── Filters ────────────────────────────────────────────────────
  filtersRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  searchWrap: {
    flex: 1,
    minWidth: 220,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#101010",
  },
  searchInput: {
    flex: 1,
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "500",
    outlineWidth: 0,
  },
  filterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  filterPillActive: {
    backgroundColor: "#F5F5F5",
    borderColor: "#F5F5F5",
  },
  filterPillTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  filterPillTxtActive: {
    color: "#0C0C0C",
  },
  sortBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#101010",
  },
  sortBtnTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  showingLine: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    marginTop: -4,
  },
  // ─── Column header + rows ───────────────────────────────────────
  colHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  colHeadThumbSpacer: {
    // Width mirrors the enlarged `thumbCol` so "Vehicle" header sits
    // directly above the vehicle *text*, not above the thumbnail. The
    // alignment holds on resize because both spacer and thumbCol use
    // the same fixed width.
    width: 144,
    flexShrink: 0,
  },
  colHeadCell: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  colHeadTxt: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  rowCard: {
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    flexDirection: "column",
  },
  rowBody: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  thumbCol: {
    // Phase 2 (Nov 2026): photo bumped from 96×72 → 144×108 (4:3)
    // for better recognisability on wide screens. Letterboxed via
    // `object-fit: contain` on a `#101112` background so wide / tall
    // aspect photos never crop.
    width: 144,
    height: 108,
    flexShrink: 0,
  },
  thumb: {
    width: 144,
    height: 108,
    borderRadius: 8,
    backgroundColor: "#101112",
    borderWidth: 1,
    borderColor: "#171717",
  },
  thumbEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  cell: {
    flexDirection: "column",
    justifyContent: "center",
    gap: 2,
  },
  cellValue: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  cellValueBold: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "800",
  },
  cellMuted: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
  },
  vehTitle: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "700",
  },
  // Row-level flex container for the make-icon + vehicle text block.
  // Keeps the icon vertically centred against the three-line text column
  // and preserves the parent cell's `flex: 3` width so adjacent columns
  // (Mileage / Condition / Recon / My offer / Status / Submitted) remain
  // byte-aligned with their header cells. Web-desktop dealer branch only.
  vehRowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  vehTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  // Phase 2 (Nov 2026): make-icon moved into a dedicated 56×56 tile
  // with the emblem at 44 px. Transparent padding across brand PNGs
  // varies wildly (VW ~15 %, Mercedes ~5 %), so a consistent-size
  // tile with contained emblem keeps the visual rhythm steady from
  // row to row. Transparent background preserves the row card tone.
  rowMakeTile: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rowMakeIcon: {
    width: 44,
    height: 44,
    flexShrink: 0,
  },
  vehSubtitle: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
  },
  // Dedicated M&M catalogue code line in the web-desktop collapsible
  // table rows. Sits between the derivative subtitle and the reference
  // row. Mono so codes line up vertically; muted so it never competes
  // with the title.
  vehMmLine: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  refRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  vehRef: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "500",
  },
  missingChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  missingChipTxt: {
    color: "#F5F5F5",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  conditionScore: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  conditionDenom: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
  },
  conditionTiles: {
    flexDirection: "row",
    gap: 4,
    marginTop: 6,
  },
  conditionTile: {
    width: 26,
    height: 20,
    borderRadius: 4,
    backgroundColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
  },
  conditionTileTxt: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
  },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
});
