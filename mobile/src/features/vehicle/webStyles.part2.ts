import { StyleSheet } from "react-native";

export const webStylesPart2 = StyleSheet.create({
  // Dimmed em-dash state — reads clearly as "no data" without the
  // alarm-colour of an error. Also skips the mono override at the
  // call site so the dash never shifts width across rows.
  tuRowValueMissing: {
    color: "#4A4D52",
    fontWeight: "700",
  },
  // Status note sits directly below the 4 rows and above the "Last
  // updated" line. Icon-prefixed so the state is parseable at a
  // glance without reading the full sentence.
  tuStatusNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#1F2124",
  },
  tuStatusNoteText: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  tuEmptyState: {
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
  },
  tuEmptyTitle: {
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  tuEmptyBody: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  // Reference anchor rendered inside the `catalogued_no_values`
  // empty-state panel. The dealer sees it as a muted supplementary
  // block, clearly separated from the main message by its own border
  // and label, so there's no risk of a reader confusing the list
  // price for a trade/retail quote.
  tuListPriceRef: {
    alignSelf: "stretch",
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    alignItems: "center",
    gap: 4,
  },
  tuListPriceLabel: {
    color: "#B5B8BE",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuListPriceAmount: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "700",
    fontVariant: ["tabular-nums"] as any,
  },
  tuListPriceCaveat: {
    color: "#B5B8BE",
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center",
    marginTop: 2,
  },
  // ─── Legacy hero styles kept for reference (no longer rendered) ──
  headerBlock: {
    flexDirection: "row",
    gap: 24,
    alignItems: "flex-start",
    flexWrap: "wrap",
  },
  headerLeft: {
    flex: 1,
    minWidth: 320,
    gap: 6,
  },
  headerDealer: {
    width: 440,
    maxWidth: "100%",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    padding: 16,
    gap: 0,
    flexDirection: "column",
    alignItems: "stretch",
  },
  miniCoverClip: {
    width: "100%",
    height: 100,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    flexShrink: 0,
  },
  miniCover: {
    width: "100%",
    height: "100%",
  },
  miniCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBottomRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    marginTop: -36,
    paddingLeft: 4,
  },
  miniAvatarWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    padding: 2,
    backgroundColor: "#101010",
    borderWidth: 2,
    borderColor: "#101010",
    flexShrink: 0,
  },
  miniAvatar: {
    width: 68,
    height: 68,
    borderRadius: 34,
  },
  miniAvatarFallback: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
  },
  miniAvatarFallbackText: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  miniBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingTop: 40,
  },
  miniName: {
    color: "#F5F5F5",
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  miniJob: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
  },
  miniCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  miniCompany: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  miniSubmitted: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
    marginTop: 4,
  },
  // ─── 2-column grid wrapper ─────────────────────────────────────────
  gridWrap: {
    flexDirection: "row",
    gap: 20,
    alignItems: "flex-start",
    flexWrap: "wrap",
  },
  leftCol: {
    flex: 2,
    minWidth: 480,
    gap: 20,
  },
  rightCol: {
    flex: 1,
    minWidth: 320,
    gap: 20,
    alignSelf: "flex-start",
  },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  breadcrumbLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  breadcrumbText: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "600",
  },
  breadcrumbRight: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  row2: {
    flexDirection: "row",
    gap: 20,
    flexWrap: "wrap",
  },
  row3: {
    flexDirection: "row",
    gap: 20,
    flexWrap: "wrap",
  },
  card: {
    flex: 1,
    minWidth: 320,
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    padding: 20,
    gap: 12,
  },
  cardHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardHeadLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  iconBadge: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
  },
  cardTitle: {
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.1,
  },
  // White rounded pill backing for the TransUnion wordmark in the
  // "TransUnion Values" card header. The logo renders cyan on
  // transparent, which would otherwise sit awkwardly on the #171717
  // card. The pill isolates the brand mark cleanly without altering
  // the logo itself. Web-desktop dealer branch only.
  tuLogoPill: {
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  tuLogoImg: {
    width: 92,
    height: 24,
  },
  cardMeta: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
  },
  cardBody: {
    color: "#B9B9B9",
    fontSize: 13,
    lineHeight: 19,
  },
  mutedLine: {
    color: "#B9B9B9",
    fontSize: 12,
  },
  eyebrow: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.6,
    textTransform: "uppercase",
    lineHeight: 16,
  },
  heroTitle: {
    color: "#F5F5F5",
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 38,
    marginTop: 2,
    flexShrink: 1,
  },
  // Hero row that holds the make-icon + title. The icon sits left of the
  // heading at 40×40 CSS px, vertically centred against the 38 px title
  // line-height. `flexShrink: 1` on the title lets long derivatives wrap
  // without pushing the icon off-screen. Dealer web-desktop branch only.
  heroTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
  },
  heroMakeIcon: {
    width: 40,
    height: 40,
    flexShrink: 0,
  },
  heroSubtitle: {
    color: "#B9B9B9",
    fontSize: 19,
    fontWeight: "500",
    marginTop: 4,
  },
  chipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  chipText: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "600",
  },
  submitterRow: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#1C1C1E",
  },
});
