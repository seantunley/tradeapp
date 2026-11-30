// Live listings for this vehicle on one site, read by the backend (/api/live-listings) and summarised: price and
// mileage spread, colours, and each listing (tap to open the advert). Results load inside the app; the site's own
// search page is offered as a link.
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch } from "@/src/api";
import { formatZAR } from "@/src/utils/format";
import { spacing, radius } from "@/src/theme";
import { siteNames, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";

type Listing = {
  year: number | null; variant: string; price: number | null; mileage_km: number | null;
  colour: string | null; location: string | null; url: string; exact: boolean;
};
type Summary = {
  count: number;
  price: { min: number; max: number; avg: number; median: number } | null;
  mileage_km: { min: number; max: number; avg: number } | null;
  colours: { colour: string; count: number }[];
};
type Result = {
  status: "ok" | "unavailable"; site: string; search_url: string; message?: string;
  total_on_site?: number; summary?: Summary; derivative_summary?: Summary; listings?: Listing[];
};

export type LiveListingsResultsProps = {
  site: ListingsSite;
  make?: string | null; model?: string | null; derivative?: string | null; year?: number | null;
  colors: any;
};

const km = (n: number | null | undefined) => (n == null ? "—" : `${n.toLocaleString("en-ZA")} km`);
const open = (url: string) => (Platform.OS === "web" ? Linking.openURL(url) : WebBrowser.openBrowserAsync(url));

export function LiveListingsResults({ site, make, model, derivative, year, colors }: LiveListingsResultsProps) {
  const styles = React.useMemo(() => makeStyles(colors), [colors]);
  const names = siteNames(site, make, model, derivative);
  const key = names && year ? `${site}|${names.make}|${names.model}|${year}|${derivative || ""}` : null;
  const [loaded, setLoaded] = useState<{ key: string; result?: Result; error?: string } | null>(null);
  const [exactOnly, setExactOnly] = useState(true);

  useEffect(() => {
    if (!key || !names || !year) return;
    let live = true;
    const qs = new URLSearchParams({
      source: site, make: names.make, model: names.model, year: String(year), derivative: derivative || "",
    });
    apiFetch(`/api/live-listings?${qs}`)
      .then((r: Result) => live && setLoaded({ key, result: r }))
      .catch((e: Error) => live && setLoaded({ key, error: e?.message || "Could not load listings" }));
    return () => { live = false; };
    // names/derivative are folded into `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!key) {
    return <Text style={styles.note}>This vehicle has no make, model or year to search with.</Text>;
  }
  const current = loaded?.key === key ? loaded : null;
  if (!current) {
    return (
      <View style={styles.loading} testID="live-listings-loading">
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.note}>Reading live listings…</Text>
      </View>
    );
  }
  const r = current.result;
  if (current.error || !r || r.status !== "ok") {
    return (
      <View style={styles.block} testID="live-listings-unavailable">
        <Text style={styles.note}>{current.error || r?.message}</Text>
        {r?.search_url ? <SiteLink url={r.search_url} site={r.site} styles={styles} colors={colors} /> : null}
      </View>
    );
  }

  const exactCount = r.derivative_summary?.count ?? 0;
  const useExact = exactOnly && exactCount > 0;
  const s = (useExact ? r.derivative_summary : r.summary)!;
  const rows = (r.listings || []).filter((l) => !useExact || l.exact);
  const topColour = s.colours[0];

  return (
    <View style={styles.block} testID="live-listings-results">
      <Text style={styles.heading}>
        {year} {names!.make} {names!.model} on {r.site}
      </Text>
      <View style={styles.scopeRow}>
        <Chip label={`Same derivative (${exactCount})`} active={useExact} disabled={!exactCount}
          onPress={() => setExactOnly(true)} styles={styles} testID="live-listings-scope-exact" />
        <Chip label={`All ${year} ${names!.model} (${r.summary?.count ?? 0})`} active={!useExact}
          onPress={() => setExactOnly(false)} styles={styles} testID="live-listings-scope-all" />
      </View>

      {s.count === 0 ? (
        <Text style={styles.note}>No listings found for this search right now.</Text>
      ) : (
        <>
          <View style={styles.grid} testID="live-listings-summary">
            <Stat label="Listings" value={String(s.count)} styles={styles} />
            <Stat label="Lowest price" value={formatZAR(s.price?.min)} styles={styles} />
            <Stat label="Highest price" value={formatZAR(s.price?.max)} styles={styles} />
            <Stat label="Average price" value={formatZAR(s.price?.avg)} styles={styles} />
            <Stat label="Median price" value={formatZAR(s.price?.median)} styles={styles} />
            <Stat label="Lowest mileage" value={km(s.mileage_km?.min)} styles={styles} />
            <Stat label="Highest mileage" value={km(s.mileage_km?.max)} styles={styles} />
            <Stat label="Average mileage" value={km(s.mileage_km?.avg)} styles={styles} />
            <Stat label="Most common colour" styles={styles}
              value={topColour ? `${topColour.colour} (${topColour.count})` : site === "autotrader" ? "Not listed" : "—"} />
          </View>
          {s.colours.length > 1 ? (
            <Text style={styles.note}>Colours: {s.colours.map((c) => `${c.colour} ${c.count}`).join(" · ")}</Text>
          ) : null}

          {rows.map((l) => (
            <TouchableOpacity key={l.url} style={styles.row} onPress={() => open(l.url)} testID="live-listings-row"
              accessibilityRole="link" accessibilityLabel={`Open ${l.year} ${l.variant} on ${r.site}`}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle} numberOfLines={1}>{l.year} {l.variant}</Text>
                <Text style={styles.rowSub} numberOfLines={1}>
                  {[km(l.mileage_km), l.colour, l.location].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <Text style={styles.rowPrice}>{formatZAR(l.price)}</Text>
              <Ionicons name="open-outline" size={14} color={colors.textSecondary} />
            </TouchableOpacity>
          ))}
        </>
      )}
      <Text style={styles.note}>
        Read {r.summary?.count ?? 0} of {r.total_on_site ?? 0} listings on {r.site}. Prices are asking prices.
      </Text>
      <SiteLink url={r.search_url} site={r.site} styles={styles} colors={colors} />
    </View>
  );
}

function Stat({ label, value, styles }: { label: string; value: string; styles: Styles }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

function Chip({ label, active, disabled, onPress, styles, testID }: {
  label: string; active: boolean; disabled?: boolean; onPress: () => void; styles: Styles; testID: string;
}) {
  return (
    <TouchableOpacity style={[styles.chip, active && styles.chipActive, disabled && { opacity: 0.4 }]}
      onPress={onPress} disabled={disabled} testID={testID}>
      <Text style={[styles.chipTxt, active && styles.chipTxtActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

function SiteLink({ url, site, styles, colors }: { url: string; site: string; styles: Styles; colors: any }) {
  return (
    <TouchableOpacity style={styles.siteLink} onPress={() => open(url)} testID="live-listings-open-site">
      <Text style={styles.siteLinkTxt}>Open this search on {site}</Text>
      <Ionicons name="open-outline" size={14} color={colors.primary} />
    </TouchableOpacity>
  );
}

type Styles = ReturnType<typeof makeStyles>;
const makeStyles = (colors: any) =>
  StyleSheet.create({
    block: { gap: spacing.sm },
    loading: { alignItems: "center", gap: 8, paddingVertical: spacing.lg },
    heading: { color: colors.text, fontSize: 15, fontWeight: "800" },
    note: { color: colors.textSecondary, fontSize: 12, lineHeight: 17 },
    scopeRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
    chip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
    chipActive: { borderColor: colors.primary, backgroundColor: colors.primary + "22" },
    chipTxt: { color: colors.textSecondary, fontSize: 12, fontWeight: "700" },
    chipTxtActive: { color: colors.primary },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    stat: {
      flexGrow: 1, flexBasis: "30%", minWidth: 96, padding: 10, borderRadius: radius.md,
      borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
    },
    statLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "600" },
    statValue: { color: colors.text, fontSize: 14, fontWeight: "800", marginTop: 2 },
    row: {
      flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border,
    },
    rowTitle: { color: colors.text, fontSize: 13, fontWeight: "700" },
    rowSub: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    rowPrice: { color: colors.text, fontSize: 13, fontWeight: "800" },
    siteLink: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 6 },
    siteLinkTxt: { color: colors.primary, fontSize: 13, fontWeight: "700" },
  });

export default LiveListingsResults;
