// Live listings for this vehicle on one site, read by the backend (/api/live-listings) and summarised: price and
// mileage spread, colours, and each listing as a card with its photo and details (tap to open the advert). Results
// load inside the app; the site's own search page is offered as a link.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image as RNImage, Linking, Platform, StyleSheet, Text, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Image } from "expo-image";
import * as WebBrowser from "expo-web-browser";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { authGeneration } from "@/src/context/authGeneration";
import { readLiveListings } from "@/src/features/vehicle/readLiveListings";
import { carsPhoneSearch, offerCarsPhoneSearch } from "@/src/features/vehicle/carsPhoneSearch";
import { formatZAR } from "@/src/utils/format";
import { spacing, radius } from "@/src/theme";
import { SITE_META, SITE_SEARCH, safeListingPhoto, safeListingUrl, siteNames, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { sastLocaleString } from "@/src/utils/sast";
import { InfoTip } from "@/src/redesign/InfoTip";
import { MATCH_TIP } from "@/src/redesign/keyTerms";
import { useAdvertDetails, type HeldDetails, type ListingAdvert } from "@/src/features/vehicle/advertDetails";
import { placeOf } from "@/src/features/vehicle/carPlace";
import { AdvertFacts, AdvertMore, AdvertSheet, advertRow, warningPill, type ListingCondition } from "@/src/redesign/vehicle/AdvertDetails";
import { PlaceNote, PlaceRow, type PlacedCar } from "@/src/redesign/vehicle/CarPlace";

export type Listing = {
  year: number | null; variant: string; price: number | null; mileage_km: number | null; colour: string | null;
  location: string | null; url: string; exact: boolean; photo: string | null; transmission: string | null;
  fuel: string | null; body: string | null; seller: string | null; note: string | null;
  /** The advert's own trim words and generation, as the backend reads them (#377). */
  trim?: string; trim_key?: string; generation?: string | null;
  /** "exact": this car: the same trim, with its fuel and gearbox stated and nothing stated that differs (#518, the
   * owner's rule); a generation, drive or body it doesn't state is named in `unconfirmed`. "wider": the same advertised
   * trim, but its fuel or gearbox isn't stated (also in `unconfirmed`). Missing (another trim or vehicle): neither. */
  match?: "exact" | "wider" | null; unconfirmed?: string[];
  /** Not this car's trim, but the same make, model, engine, fuel and gearbox with nothing stated that differs (#712). */
  similar?: boolean;
  /** WeBuyCars' own inspection of the car (#1529). */
  condition?: ListingCondition | null;
  /** What a Cars.co.za advert says: its condition, roadworthy and note (#1607). */
  advert?: ListingAdvert | null;
};
export type Summary = {
  count: number;
  price: { min: number; max: number; avg: number; median: number } | null;
  mileage_km: { min: number; max: number; avg: number } | null;
  colours: { colour: string; count: number }[];
};
type Result = {
  status: "ok" | "unavailable" | "disabled"; site: string; search_url: string; message?: string; reason?: string;
  total_on_site?: number; summary?: Summary; derivative_summary?: Summary; listings?: Listing[];
  criteria?: { fuel?: string | null; transmission?: string | null; year_from: number; year_to: number; rating?: number };
  /** This car's own trim and generation, read the same way as each advert's. */
  car?: { trim: string; trim_key: string; generation: string | null };
  fetched_at?: number;
  older_observation?: boolean;
  /** The years beside the car's own were read too (#1603): they follow it in their own section. */
  nearby?: boolean;
};

// ---- Filters (#377): match, year, trim and generation, each "all" or one value; every figure is worked out on the
// rows shown. Match: "exact" (the default: confirmed adverts only) or "wider" (those plus the same advertised trim with
// details not confirmed). Trim and generation are chosen only once the match is widened to all adverts.
export type Dim = "match" | "year" | "trim" | "gen";
export type Filters = Record<Dim, string>;
export const ALL = "all";
const DIMS: Dim[] = ["match", "year", "trim", "gen"];
const DIM_LABEL: Record<Dim, string> = { match: "Match", year: "Year", trim: "Trim", gen: "Generation" };
const MATCHES: [string, string][] = [["exact", "Exact match"], ["wider", "Same trim, not confirmed"], ["similar", "Similar trims"]];
/** An advert's year as a whole number, or null when it states none (whatever type the backend sent it as). */
export const yearOf = (l: Pick<Listing, "year">): number | null => {
  const y = Number(l.year);
  return Number.isInteger(y) && y > 0 ? y : null;
};
const valueOf = (l: Listing, d: Dim) =>
  d === "year" ? String(yearOf(l) ?? "") : d === "trim" ? (l.trim_key ?? l.variant.toLowerCase()) : (l.generation ?? "");
const labelOf = (l: Listing, d: Dim) =>
  d === "year" ? (yearOf(l) ? String(yearOf(l)) : "Year not given")
    : d === "trim" ? (l.trim || l.variant || "Trim not given") : (l.generation || "Not stated");
const passes = (l: Listing, d: Dim, v: string, f: Filters) =>
  v === ALL || (d === "match" ? (v === "exact" ? l.match === "exact" : v === "wider" ? !!l.match  // wider includes the exact ones
    : !!l.match || !!l.similar)  // similar includes both (#712)
    : (d === "trim" || d === "gen") && f.match !== ALL ? true : valueOf(l, d) === v);

export const applyFilters = (rows: Listing[], f: Filters, except?: Dim) =>
  rows.filter((l) => DIMS.every((d) => d === except || passes(l, d, f[d], f)));

/** One filter's options: every value in the results, each with its count given the other filters (e.g. 2021 (4) ·
 * 2026 (2)). Years newest first; trims and generations most common first; the match as exact, then wider. */
export function filterOptions(rows: Listing[], f: Filters, d: Dim): { key: string; label: string; count: number; total: number }[] {
  if (d === "match") {
    const base = applyFilters(rows, f, d);
    return MATCHES.map(([key, label]) => ({ key, label, count: base.filter((l) => passes(l, d, key, f)).length,
      total: rows.filter((l) => passes(l, d, key, f)).length }));
  }
  const seen = new Map<string, { key: string; label: string; count: number; total: number }>();
  for (const l of rows) {
    const k = valueOf(l, d);
    const o = seen.get(k) ?? { key: k, label: labelOf(l, d), count: 0, total: 0 };
    o.total += 1;
    seen.set(k, o);
  }
  for (const l of applyFilters(rows, f, d)) seen.get(valueOf(l, d))!.count += 1;
  const opts = [...seen.values()];
  return d === "year" ? opts.sort((a, b) => b.key.localeCompare(a.key)) : opts.sort((a, b) => b.total - a.total);
}

/** The default view: the exact adverts of this car's own year. Some may leave a generation, drive or body unstated:
 * each says so, and so does the figure (#519 review). Adverts that don't state their fuel or gearbox aren't in it. */
export function defaultFilters(carYear?: number | null): Filters {
  return { match: "exact", year: carYear ? String(carYear) : ALL, trim: ALL, gen: ALL };
}

/** Exact adverts of other years than the car's own: how many, and from which year to which (owner, 9 Dec 2026, #718:
 *  WeBuyCars had 8 exact BMW X1s from 2022 to 2024 and none for 2025, and said only "0 exact matches"). None: null. */
export function otherYears(all: Listing[], carYear?: number | null): { n: number; from: number; to: number } | null {
  if (!carYear) return null;
  const years = all.filter((l) => l.match === "exact" && yearOf(l) && yearOf(l) !== Number(carYear)).map((l) => yearOf(l) as number);
  return years.length ? { n: years.length, from: Math.min(...years), to: Math.max(...years) } : null;
}

/** What the rows shown say about their years, whatever filter produced them (review of PR #719: the warning must follow
 *  the rows, not the way the view was reached). Null when every row is the car's own year, or the car has no year.
 *  A single other year, a mix, and adverts that state no year are each said plainly: a figure from them is never
 *  presented as the car's own year. */
export function yearDisclosure(rows: Listing[], carYear?: number | null): string | null {
  const own = Number(carYear);
  if (!carYear || !Number.isInteger(own)) return null;
  const years = rows.map(yearOf);
  const others = years.filter((y): y is number => y != null && y !== own);
  const unknown = years.filter((y) => y == null).length;
  if (!others.length && !unknown) return null;
  const sameYear = years.filter((y) => y === own).length;
  const span = others.length ? yearSpan({ from: Math.min(...others), to: Math.max(...others) }) : "";
  const parts: string[] = [];
  if (others.length) parts.push(`${others.length === rows.length ? "all" : others.length} ${others.length === 1 ? "is" : "are"} from ${span}`);
  if (unknown) parts.push(`${unknown} ${unknown === 1 ? "doesn't" : "don't"} state a year`);
  const lead = sameYear
    ? `These figures mix years: of ${rows.length} advert${rows.length === 1 ? "" : "s"}, ${sameYear} ${sameYear === 1 ? "is" : "are"} ${own}, and ${parts.join(" and ")}.`
    : `None of these adverts is confirmed as ${own}: ${parts.join(" and ")}.`;
  return `${lead} They are not ${own}'s value. Choose ${own} to see only its own.`;
}

/** The view the pop-up opens on: the car's own year, unless it has no exact advert and other years do: then those, each
 *  labelled with its year, so there is something to compare (#718). Prices of other years are never the car's own figure. */
export function openingFilters(all: Listing[], carYear?: number | null): Filters {
  const own = defaultFilters(carYear);
  return applyFilters(all, own).length === 0 && otherYears(all, carYear) ? { ...own, year: ALL } : own;
}

/** Shown below the exact matches when the view opens (owner, 11 Dec 2026, #869): the same trim not confirmed, and other
 *  trims of this model with the same engine, fuel and gearbox, for the same year filter. Never in the figures. */
export const similarBelow = (all: Listing[], f: Filters) =>
  f.match === "exact" ? applyFilters(all, { ...f, match: "similar" }).filter((l) => l.match !== "exact") : [];

/** The other years' adverts the server read beside the car's own year (few adverts of its own, owner, 29 Dec 2026,
 *  #1603): the exact ones first, then other trims with the same engine, fuel and gearbox. Never in the figures. */
export const nearbyYears = (all: Listing[], carYear?: number | null) =>
  applyFilters(all, { match: "similar", year: ALL, trim: ALL, gen: ALL }).filter((l) => yearOf(l) && yearOf(l) !== Number(carYear))
    .sort((a, b) => Number(b.match === "exact") - Number(a.match === "exact"));

/** "2022" or "2022–2024". */
export const yearSpan = (o: { from: number; to: number }) => (o.from === o.to ? String(o.from) : `${o.from}–${o.to}`);

/** Price and mileage figures for exactly these listings (the same figures as the backend's summarise). */
export function summarise(rows: Listing[]): Summary {
  const prices = rows.map((l) => l.price).filter((p): p is number => !!p).sort((a, b) => a - b);
  const kms = rows.map((l) => l.mileage_km).filter((k): k is number => k != null);
  const avg = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[mid] : Math.round((prices[mid - 1] + prices[mid]) / 2);
  const colours = new Map<string, number>();
  rows.forEach((l) => { if (l.colour) colours.set(l.colour, (colours.get(l.colour) ?? 0) + 1); });
  return {
    count: rows.length,
    price: prices.length ? { min: prices[0], max: prices[prices.length - 1], avg: avg(prices), median } : null,
    mileage_km: kms.length ? { min: Math.min(...kms), max: Math.max(...kms), avg: avg(kms) } : null,
    colours: [...colours.entries()].sort((a, b) => b[1] - a[1]).map(([colour, count]) => ({ colour, count })),
  };
}

export type LiveListingsResultsProps = {
  site: ListingsSite;
  make?: string | null; model?: string | null; derivative?: string | null; year?: number | null;
  /** The original buttons' criteria: the derivative's production years (year to yearTo), fuel and gearbox. */
  yearTo?: number | null; fuel?: string | null; transmission?: string | null;
  /** The car's own year: the default year filter (the search itself covers the derivative's production years). */
  carYear?: number | null;
  /** The car being viewed, sent so the backend can keep re-checking its search while it is open for cover (#345). */
  submissionId?: string | null;
  /** The car on screen, shown at its place among the exact matches of its year (#1532). */
  placed?: PlacedCar | null;
  colors: any;
  /** Desktop-width layout: bigger photos and a wider summary grid. */
  wide?: boolean;
  /** Another look for the same results (the Car Feed listings sheet, #621): styles with these keys. */
  skin?: { styles: (wide: boolean) => ListingsStyles };
};

const yearsOf = (found: Listing[]) => {
  const all = found.map((l) => yearOf(l) as number);
  return { from: Math.min(...all), to: Math.max(...all) };
};
const km = (n: number | null | undefined) => (n == null ? "—" : `${n.toLocaleString("en-ZA")} km`);
const openSafe = (url: unknown, site: ListingsSite) => {
  const safe = safeListingUrl(url, site);  // never open a link that isn't the site's own HTTPS page
  if (safe) (Platform.OS === "web" ? Linking.openURL(safe) : WebBrowser.openBrowserAsync(safe));
};
const asAt = (t?: number) => (t ? sastLocaleString(t * 1000, "en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null);

export function LiveListingsResults({
  site, make, model, derivative, year, yearTo, fuel, transmission, carYear, submissionId, placed, colors, wide, skin,
}: LiveListingsResultsProps) {
  const styles = React.useMemo(() => skin?.styles(!!wide) ?? makeStyles(colors, !!wide), [colors, wide, skin]);
  const meta = SITE_META[site];
  const names = siteNames(site, make, model, derivative);
  const toYear = yearTo && year && yearTo >= year ? yearTo : year;
  const years = year && toYear && toYear !== year ? `${year}–${toYear}` : `${year ?? ""}`;
  // One search for one car: another vehicle (even with the same search) or site is a new key.
  const generation = authGeneration();
  const key = names && year
    ? `${generation}|${site}|${names.make}|${names.model}|${year}|${toYear}|${fuel || ""}|${transmission || ""}|${derivative || ""}|${model || ""}|${carYear ?? ""}|${submissionId ?? ""}`
    : null;
  const [loaded, setLoaded] = useState<{ key: string; result?: Result; error?: string; pending?: boolean; more?: boolean; link?: string } | null>(null);
  const [attempt, setAttempt] = useState(0); // "Try again" re-runs the search
  // The filters chosen belong to one search; a new vehicle or site starts on the default view (this car, exact).
  // The pop-up unmounts this when closed, so each opening starts there too.
  const [chosen, setChosen] = useState<{ key: string | null; f: Partial<Filters> }>({ key: null, f: {} });
  const choose = (d: Dim, v: string) => setChosen((c) => ({ key, f: { ...(c.key === key ? c.f : {}), [d]: v } }));

  useEffect(() => {
    if (!key || !names || !year) return;
    const controller = new AbortController();
    let live = true;
    const isCurrent = () => live && generation === authGeneration();
    const qs = new URLSearchParams({
      source: site, make: names.make, model: names.model, year: String(year), year_to: String(toYear ?? year),
      fuel: fuel || "", transmission: transmission || "", derivative: derivative || "", model_name: model || "",
    });
    if (submissionId) qs.set("submission_id", submissionId);
    // The car's own year is searched first (#1483), and with few adverts the years beside it too (#1603).
    if (Number.isInteger(Number(carYear)) && Number(carYear) > 0) qs.set("car_year", String(Number(carYear)));
    let link: string | undefined;
    readLiveListings<Result>(`/api/live-listings?${qs}`, controller, generation, (part: Result) => {
      link = safeListingUrl(part.search_url, site) || SITE_SEARCH[site];
      // The car's own year may be here already, with the years beside it still to come.
      if (isCurrent()) setLoaded((was) => Array.isArray(part.listings) ? { key, result: { ...part, status: "ok" }, more: true, link }
        : was?.key === key && was.more ? was : { key, pending: true, link });
    }).then(result => {
      // Adverts already on screen stay, whatever the last answer is: only the other years are missing.
      if (isCurrent()) setLoaded((was) => result?.status !== "ok" && was?.key === key && was.more ? { ...was, more: false } : { key, result, link });
    }).catch((e: Error) => {
      if (isCurrent()) setLoaded((was) => was?.key === key && was.more ? { ...was, more: false } : { key, link, error: e?.message || "Could not load listings" });
    });
    return () => { live = false; controller.abort(); };
    // names/derivative are folded into `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, generation]);

  const current = loaded?.key === key ? loaded : null;
  const r = current?.result;
  const all = r?.status === "ok" && Array.isArray(r.listings) ? r.listings : [];
  const picked = chosen.key === key; // the person has chosen a filter themselves
  // With the years beside it in their own section, the figures are the own year's or there are none (#1603).
  const f: Filters = { ...(r?.nearby ? defaultFilters(carYear) : openingFilters(all, carYear)), ...(picked ? chosen.f : {}) };
  const opened = !picked && f.year === ALL && carYear ? otherYears(all, carYear) : null; // opened on other years (#718)
  // Whatever the filters show, the car's own year comes first (#1603).
  const ownFirst = (found: Listing[]) => found.sort((a, b) => Number(yearOf(b) === Number(carYear)) - Number(yearOf(a) === Number(carYear)));
  const rows = ownFirst(applyFilters(all, f));
  const similar = picked && "match" in chosen.f ? [] : ownFirst(similarBelow(all, f));
  const nearby = !picked && r?.nearby && f.year === String(carYear) ? nearbyYears(all, carYear) : [];
  // The car has a place only among the adverts it is placed by: the exact matches of its own year.
  const ownView = f.match === "exact" && !!carYear && f.year === String(carYear);
  const mileage = placed?.mileage ?? null;
  const place = useMemo(() => (r?.status === "ok" && Array.isArray(r.listings) && ownView && mileage != null
    ? placeOf(applyFilters(r.listings, defaultFilters(carYear)), mileage) : null), [r, ownView, carYear, mileage]);
  const placeRow = useRef<View>(null);
  const showPlace = () => { // a DOM element on the web
    const el = placeRow.current as unknown as HTMLElement | null;
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  };
  const details = useAdvertDetails(key, site === "autotrader" ? [...rows, ...similar, ...nearby].filter((l) => safeListingUrl(l.url, site)).map((l) => l.url) : []);
  const [reading, setReading] = useState<{ open: boolean; l: Listing } | null>(null);
  const nameOf = (l: Listing) => `${l.year ?? ""} ${names?.make} ${names?.model} ${l.variant}`.trim();
  const card = (l: Listing, testID?: string) => (
    <ListingCard key={l.url} l={l} title={nameOf(l)} site={site} styles={styles} colors={colors} wide={!!wide} testID={testID}
      details={l.advert ?? details.of(l.url)} load={details.load} onRetry={details.retry} onRead={() => setReading({ open: true, l })} />
  );

  const header = (sub: string, phone?: { yearLabel: string; model: string }) => (
    <View style={styles.header}>
      <RNImage source={meta.logo} style={styles.headerLogo} resizeMode="contain" accessibilityIgnoresInvertColors />
      <View style={{ flex: 1 }}>
        <Text style={styles.heading} numberOfLines={1}>
          {phone?.yearLabel ?? (r?.criteria ? yearSpan({ from: r.criteria.year_from, to: r.criteria.year_to }) : years)} {names?.make} {phone?.model ?? names?.model}
        </Text>
        <Text style={styles.sub}>{sub}</Text>
      </View>
    </View>
  );

  if (!key) {
    return <Text style={styles.note}>This vehicle has no make, model or year to search with.</Text>;
  }
  const siteUrl = safeListingUrl(r?.search_url, site) || current?.link || SITE_SEARCH[site];
  if (!current || current.pending) {
    return (
      <View style={styles.block}>
        {header(`Searching ${meta.label}…`)}
        <View style={styles.loading} testID="live-listings-loading">
          <TradeAppLoading color={colors.primary} />
          <Text style={styles.note} accessibilityLiveRegion="polite">
            {current?.pending ? "We’re checking for matching adverts. Results will appear here." : `Reading live listings on ${meta.label}…`}
          </Text>
        </View>
        {current?.pending ? <ViewOnSite url={siteUrl} site={site} styles={styles} colors={colors} /> : null}
      </View>
    );
  }
  if (current.error || !r || r.status !== "ok" || !Array.isArray(r.listings)) {
    // An authorised response is required. Never load another origin after an API error,
    // on a disabled site or while a queued result is still on its way.
    const phone = names && Platform.OS === "web" && typeof window !== "undefined" &&
      offerCarsPhoneSearch(site, r, !!wide, window.navigator.userAgent, !!window.matchMedia?.("(pointer: coarse)").matches)
      ? carsPhoneSearch(names, carYear, year, toYear, transmission, derivative) : null;
    const retry = r?.status === "disabled" ? null : (
      <Text testID="live-listings-retry" accessibilityRole="button" style={[styles.note, { color: colors.primary, fontWeight: "600" }]}
        onPress={() => { setLoaded(null); setAttempt((n) => n + 1); }}>
        Try again
      </Text>
    );
    if (phone) {
      return (
        <View style={styles.block} testID="cars-phone-search">
          {header([meta.label, phone.gear].filter(Boolean).join(" · "), phone)}
          <ViewOnSite url={phone.url} site={site} styles={styles} colors={colors} />
          <CarsPhonePage key={key} url={phone.url} styles={styles} />
          {retry}
        </View>
      );
    }
    return (
      <View style={styles.block} testID="live-listings-unavailable">
        {header(meta.label)}
        <Text style={styles.note}>{current.error || r?.message || "We couldn’t load these listings."}</Text>
        {retry}
        <SiteLink url={siteUrl} site={site} styles={styles} colors={colors} />
      </View>
    );
  }

  const yearNote = yearDisclosure(rows, carYear); // follows the rows shown, however the view was reached
  const s = summarise(rows);  // every figure is for exactly the listings shown
  const unstated = rows.filter((l) => l.unconfirmed?.length).length; // the figure never reads as all confirmed
  const topColour = s.colours[0];
  const widened = f.match !== "exact";
  // Listed under the exact matches, outside the figures, until the person picks a Match filter themselves (#869).

  return (
    <View style={styles.block} testID="live-listings-results">
      {r.older_observation && <Text style={styles.note} testID="market-observation-age">
        Saved prices from {asAt(r.fetched_at)} SAST. Availability and asking prices may have changed.
      </Text>}
      {header([`${r.total_on_site ?? 0} listed on ${meta.label}`, r.criteria?.fuel, r.criteria?.transmission,
        site === "autotrader" ? (r.criteria?.rating === 0 ? "all dealers" : `dealers rated ${r.criteria?.rating ?? 3}+`) : null, "asking prices"].filter(Boolean).join(" · "))}
      <ViewOnSite url={siteUrl} site={site} styles={styles} colors={colors} />{/* the site itself, in-app (#341) */}
      {DIMS.map((d) => {
        if ((d === "trim" || d === "gen") && f.match !== ALL) return null;  // the match already fixes them
        const opts = filterOptions(all, f, d);
        // The match is always offered; the others when the results differ on them, or this car's year is in none.
        // The car's own year is always offered, even when no advert of any kind has it, so the view can always go back to it.
        const ownMissing = d === "year" && !!carYear && !opts.some((o) => o.key === String(carYear));
        if (d !== "match" && !ownMissing && opts.length < 2 && (f[d] === ALL || opts.some((o) => o.key === f[d]))) return null;
        const missing = f[d] !== ALL && !opts.some((o) => o.key === f[d]);
        return (
          <View key={d} style={styles.scopeRow} testID={`live-listings-filter-${d}`}>
            <Text style={styles.filterLabel}>{DIM_LABEL[d]}</Text>
            {d === "match" ? <InfoTip {...MATCH_TIP} /> : null}
            {d === "match" ? null : <Chip label={`All (${applyFilters(all, f, d).length})`} active={f[d] === ALL}
              onPress={() => choose(d, ALL)} styles={styles} testID={`live-listings-${d}-all`} />}
            {missing || ownMissing ? (
              <Chip label={`${missing ? f[d] : carYear} (0)`} active={missing} onPress={() => choose(d, missing ? f[d] : String(carYear))}
                styles={styles} testID={`live-listings-${d}-own`} />
            ) : null}
            {opts.map((o) => (
              <Chip key={o.key} label={`${o.label} (${o.count})`} active={f[d] === o.key} onPress={() => choose(d, o.key)}
                styles={styles} testID={`live-listings-${d}-${o.key || "none"}`} />
            ))}
            {d === "match" ? <Chip label={`All adverts (${applyFilters(all, f, d).length})`} active={f[d] === ALL}
              onPress={() => choose(d, ALL)} styles={styles} testID="live-listings-match-all" /> : null}
          </View>
        );
      })}
      {yearNote ? (
        <Text style={styles.wider} testID="live-listings-other-years-note">
          {`${opened ? `No exact match for ${carYear}. Showing the exact matches from other years (${yearSpan(opened)}), each with its own year. ` : ""}${yearNote}`}
        </Text>
      ) : null}
      {widened ? (
        <Text style={styles.wider} testID="live-listings-wider-note">
          {f.match === "wider"
            ? "Wider view: adverts of this trim that don't state their fuel or gearbox are included, so these figures are not this car's exact value."
            : f.match === "similar"
              ? "Similar trims view: the exact matches, the same trim with details not confirmed (labelled SAME TRIM, NOT CONFIRMED), and other trims of this model with the same engine, fuel and gearbox (labelled SIMILAR TRIM), for comparison. These figures are not this car's exact value."
              : "Wider view: all adverts read, other trims and vehicles included, so these figures are not this car's value."}
        </Text>
      ) : null}

      {s.count === 0 ? (
        <Text style={styles.note} testID="live-listings-none">
          {!all.length ? "No listings found for this search right now."
            : f.match === "exact"
              ? `No advert is confirmed as this car for its year (the same trim, with the fuel and gearbox stated and nothing stated that differs), so there is no figure.${similar.length || nearby.length ? " Similar adverts are listed below." : ""}`
              : "No adverts match these filters."}
        </Text>
      ) : (
        <>
          <View style={styles.priceBand} testID="live-listings-summary">
            <BandStat label="Lowest" value={formatZAR(s.price?.min)} styles={styles} />
            <BandStat label="Average" value={formatZAR(s.price?.avg)} styles={styles} strong />
            <BandStat label="Highest" value={formatZAR(s.price?.max)} styles={styles} />
          </View>
          <View style={styles.grid}>
            <Stat icon="list-outline" label="Listings" value={String(s.count)} styles={styles} colors={colors} />
            <Stat icon="pricetag-outline" label="Median price" value={formatZAR(s.price?.median)} styles={styles} colors={colors} />
            <Stat icon="speedometer-outline" label="Lowest mileage" value={km(s.mileage_km?.min)} styles={styles} colors={colors} />
            <Stat icon="speedometer-outline" label="Highest mileage" value={km(s.mileage_km?.max)} styles={styles} colors={colors} />
            <Stat icon="analytics-outline" label="Average mileage" value={km(s.mileage_km?.avg)} styles={styles} colors={colors} />
            <Stat icon="color-palette-outline" label="Most common colour" styles={styles} colors={colors}
              value={topColour ? `${topColour.colour} (${topColour.count})` : site === "autotrader" ? "Not listed" : "—"} />
          </View>
          {unstated ? (
            <Text style={styles.note} testID="live-listings-unstated">
              {`${s.count === 1 ? "This advert doesn't" : `${unstated} of these ${s.count} adverts ${unstated === 1 ? "doesn't" : "don't"}`} state every detail (generation, drive or body), so ${unstated === 1 ? "it is" : "they are"} counted as this car without that being confirmed.`}
            </Text>
          ) : null}
          {s.colours.length > 1 ? (
            <Text style={styles.note}>Colours: {s.colours.map((c) => `${c.colour} ${c.count}`).join(" · ")}</Text>
          ) : null}

          {/* ponytail: the jump is web only (phones use the web app); a store build needs the sheet's ScrollView ref. */}
          {place && placed ? <PlaceNote place={place} own={placed.own} listed={rows.length} onShow={Platform.OS === "web" ? showPlace : undefined} /> : null}
          <Text style={styles.sectionTitle}>{rows.length} listing{rows.length === 1 ? "" : "s"}</Text>
          {rows.slice(0, place?.at ?? rows.length).map((l) => card(l))}
          {place?.at != null && placed ? (
            <PlaceRow place={place} car={placed} rowRef={placeRow} styles={styles} wide={!!wide}
              specs={[km(mileage), transmission, fuel].filter((t): t is string => !!t)} />
          ) : null}
          {place?.at != null ? rows.slice(place.at).map((l) => card(l)) : null}
        </>
      )}
      {similar.length ? (
        <View testID="live-listings-similar">
          <Text style={styles.sectionTitle}>{similar.length} similar listing{similar.length === 1 ? "" : "s"}</Text>
          <Text style={styles.note}>Other trims of this model with the same engine, fuel and gearbox, and adverts of this trim with details not confirmed. Each is labelled. They are not in the figures above.</Text>
          {similar.map((l) => card(l, "live-listings-similar-row"))}
        </View>
      ) : null}
      {nearby.length ? (
        <View testID="live-listings-nearby">
          <Text style={styles.sectionTitle}>
            {`${nearby.length} from other years (${yearSpan(yearsOf(nearby))})`}
          </Text>
          <Text style={styles.note}>{`Few adverts are from ${carYear}, so these years are listed too. They are not in the figures above.`}</Text>
          {nearby.map((l) => card(l, "live-listings-nearby-row"))}
        </View>
      ) : null}
      {current.more ? <Text style={styles.note} accessibilityLiveRegion="polite" testID="live-listings-more">Looking for adverts from the years around {carYear}…</Text> : null}
      <Text style={styles.note}>
        Read {all.length} of {r.total_on_site ?? 0} listings on {meta.label}
        {asAt(r.fetched_at) ? ` as at ${asAt(r.fetched_at)} SAST` : ""}. These are asking prices on
        public adverts, not sold prices or a valuation. The figures cover only the adverts shown
        {similar.length || nearby.length ? " above them, never the listings below." : "."}
        {" The trim, generation, drive and body are read from each advert's wording. An exact match has the same trim with its fuel and gearbox stated and nothing stated that differs. It may leave out its generation, drive or body, so check the advert itself."}
      </Text>
      {reading ? (
        <AdvertSheet open={reading.open} onClose={() => setReading({ ...reading, open: false })} onOpenAdvert={() => openSafe(reading.l.url, site)}
          site={site} title={nameOf(reading.l)} details={reading.l.advert ?? details.of(reading.l.url)} condition={reading.l.condition}
          line={[formatZAR(reading.l.price), km(reading.l.mileage_km), [reading.l.seller, reading.l.location].filter(Boolean).join(", ")].filter(Boolean).join(" · ")} />
      ) : null}
    </View>
  );
}

function ListingCard({ l, title, site, styles, colors, wide, testID = "live-listings-row", details, load, onRetry, onRead }: {
  l: Listing; title: string; site: ListingsSite; styles: Styles; colors: any; wide: boolean; testID?: string;
  details: HeldDetails; load: (url: string) => void; onRetry: () => void; onRead: () => void;
}) {
  const specs = [km(l.mileage_km), l.transmission, l.fuel, l.body, l.colour].filter(Boolean) as string[];
  const warnings = details?.warnings ?? [];
  // The photo and the words open the advert (one keyboard stop, the words). The details row's own button sits beside
  // that link, never inside it.
  const photo = (
    <TouchableOpacity onPress={() => openSafe(l.url, site)} activeOpacity={0.85} accessible={false} focusable={false}>
      <View style={styles.photoWrap}>
        {safeListingPhoto(l.photo, site) ? (
          <Image source={{ uri: safeListingPhoto(l.photo, site)! }} style={styles.photo} contentFit="cover" transition={150}
            accessibilityLabel={title} />
        ) : (
          <Ionicons name="car-outline" size={28} color={colors.textSecondary} />
        )}
        {l.match === "exact" ? <Text style={styles.badge}>EXACT MATCH</Text>
          : l.match === "wider" ? <Text style={[styles.badge, styles.badgeWider]}>SAME TRIM, NOT CONFIRMED</Text>
          : l.similar ? <Text style={[styles.badge, styles.badgeWider]}>SIMILAR TRIM</Text> : null}
      </View>
    </TouchableOpacity>
  );
  const words = (
    <TouchableOpacity style={{ flexDirection: "row", gap: 12, minWidth: 0 }} onPress={() => openSafe(l.url, site)}
      accessibilityRole="link" accessibilityLabel={[`Open ${title} on ${SITE_META[site].label}`, ...warnings].join(". ")} activeOpacity={0.85}>
      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <Text style={styles.cardTitle} numberOfLines={2}>{title}</Text>
          <Text style={styles.cardPrice}>{formatZAR(l.price)}</Text>
        </View>
        <View style={styles.specRow}>
          {warnings.map((t) => <Text key={t} style={[styles.spec, warningPill]} testID="advert-warning">{t}</Text>)}
          {specs.map((t) => <Text key={t} style={styles.spec}>{t}</Text>)}
        </View>
        <Text style={styles.seller} numberOfLines={1}>
          {[l.seller, l.location].filter(Boolean).join(" · ")}
        </Text>
        {l.note && !l.condition ? <Text style={styles.noteLine} numberOfLines={1}>{l.note}</Text> : null}
      </View>
      <Ionicons name="open-outline" size={14} color={colors.textSecondary} style={{ alignSelf: "flex-start" }} />
    </TouchableOpacity>
  );
  const ours = !!safeListingUrl(l.url, site);
  const facts = ours && <AdvertFacts site={site} url={l.url} details={details} condition={l.condition} load={load} wide={wide} />;
  const more = ours && <AdvertMore details={details} condition={l.condition} title={title} onRetry={onRetry} onRead={onRead} wide={wide} />;
  return wide ? (
    <View style={styles.card} testID={testID}>
      {photo}
      <View style={{ flex: 1, minWidth: 0 }}>{words}<View style={advertRow}>{facts}{more}</View></View>
    </View>
  ) : (
    <View style={styles.card} testID={testID}>
      <View style={{ width: StyleSheet.flatten(styles.photoWrap).width, gap: 10 }}>{photo}{facts}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>{words}{more}</View>
    </View>
  );
}

function BandStat({ label, value, styles, strong }: { label: string; value: string; styles: Styles; strong?: boolean }) {
  return (
    <View style={styles.bandStat}>
      <Text style={styles.bandLabel}>{label}</Text>
      <Text style={[styles.bandValue, strong && styles.bandValueStrong]}>{value}</Text>
    </View>
  );
}

function Stat({ icon, label, value, styles, colors }: {
  icon: React.ComponentProps<typeof Ionicons>["name"]; label: string; value: string; styles: Styles; colors: any;
}) {
  return (
    <View style={styles.stat}>
      <View style={styles.statHead}>
        <Ionicons name={icon} size={13} color={colors.textSecondary} />
        <Text style={styles.statLabel}>{label}</Text>
      </View>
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

/** "View on <site>": the site's own search for this car, in the in-app browser on a phone (Done returns to the
 * app) and a new tab on the web. Ordinary browsing: TradeAPP reads nothing from it. */
function ViewOnSite({ url, site, styles, colors }: { url: string; site: ListingsSite; styles: Styles; colors: any }) {
  return (
    <TouchableOpacity style={[styles.viewOnSite, { borderColor: SITE_META[site].accent }]} onPress={() => openSafe(url, site)}
      testID="live-listings-view-on-site" accessibilityRole="link" accessibilityLabel={`View on ${SITE_META[site].label}`}>
      <RNImage source={SITE_META[site].logo} style={styles.viewOnSiteLogo} resizeMode="contain" />
      <Text style={styles.viewOnSiteTxt}>View on {SITE_META[site].label}</Text>
      <Ionicons name="open-outline" size={15} color={colors.text} />
    </TouchableOpacity>
  );
}

/** Display only. The host opts in after provider approval. A frame load event can also
 * mean a blocked document. Keep the direct link above the frame in every state. */
function CarsPhonePage({ url, styles }: { url: string; styles: Styles }) {
  const allowed = typeof document !== "undefined" &&
    document.head.querySelector('meta[name="tradeapp-cars-frame"]')?.getAttribute("content") === "https://www.cars.co.za";
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    const denied = (event: SecurityPolicyViolationEvent) => {
      if (event.disposition === "enforce" && event.effectiveDirective === "frame-src" &&
          /^https:\/\/www\.cars\.co\.za(?:\/|$)/.test(event.blockedURI)) setBlocked(true);
    };
    document.addEventListener("securitypolicyviolation", denied);
    return () => document.removeEventListener("securitypolicyviolation", denied);
  }, [allowed]);
  if (!allowed || blocked) {
    return <Text style={styles.note}>Open the filtered search above to see adverts for this vehicle.</Text>;
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.note}>If the page stays blank, tap View on Cars.co.za above.</Text>
      <iframe title="Cars.co.za vehicle search" data-testid="cars-phone-page"
        src={url} sandbox="allow-forms allow-same-origin allow-scripts" referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'"
        onError={() => setBlocked(true)}
        style={{ width: "100%", height: "clamp(300px, 52dvh, 600px)", border: 0, borderRadius: 12, backgroundColor: "#fff" }} />
    </View>
  );
}

function SiteLink({ url, site, styles, colors }: { url: string; site: ListingsSite; styles: Styles; colors: any }) {
  return (
    <TouchableOpacity style={styles.siteLink} onPress={() => openSafe(url, site)} testID="live-listings-open-site">
      <Text style={styles.siteLinkTxt}>Open this search on {SITE_META[site].label}</Text>
      <Ionicons name="open-outline" size={14} color={colors.primary} />
    </TouchableOpacity>
  );
}

type Styles = ReturnType<typeof makeStyles>;
export type ListingsStyles = Styles;
const makeStyles = (colors: any, wide: boolean) => {
  const photoW = wide ? 168 : 112;
  return StyleSheet.create({
    block: { gap: spacing.sm + 2 },
    loading: { alignItems: "center", gap: 8, paddingVertical: spacing.xl },
    header: { flexDirection: "row", alignItems: "center", gap: 12 },
    headerLogo: { width: 44, height: 44, borderRadius: 10, backgroundColor: "#FFFFFF" },
    filterLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: "700", alignSelf: "center", marginRight: 2 },
    viewOnSite: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 10,
      paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, backgroundColor: colors.card, alignSelf: "flex-start" },
    viewOnSiteLogo: { width: 20, height: 20, borderRadius: 4, backgroundColor: "#FFFFFF" },
    viewOnSiteTxt: { color: colors.text, fontSize: 14, fontWeight: "700" },
    heading: { color: colors.text, fontSize: wide ? 18 : 16, fontWeight: "800" },
    sub: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    sectionTitle: { color: colors.text, fontSize: 13, fontWeight: "800", marginTop: spacing.sm, letterSpacing: 0.3 },
    note: { color: colors.textSecondary, fontSize: 12, lineHeight: 17 },
    scopeRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
    chip: { paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
    chipActive: { borderColor: colors.primary, backgroundColor: colors.primary + "1A" },
    chipTxt: { color: colors.textSecondary, fontSize: 12, fontWeight: "700" },
    chipTxtActive: { color: colors.primary },
    priceBand: {
      flexDirection: "row", borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border,
      backgroundColor: colors.card, paddingVertical: 14,
    },
    bandStat: { flex: 1, alignItems: "center", gap: 4 },
    bandLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase" },
    bandValue: { color: colors.text, fontSize: wide ? 18 : 15, fontWeight: "800" },
    bandValueStrong: { fontSize: wide ? 22 : 18 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    stat: {
      flexGrow: 1, flexBasis: wide ? "30%" : "45%", minWidth: 130, padding: 10, borderRadius: radius.md,
      borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
    },
    statHead: { flexDirection: "row", alignItems: "center", gap: 5 },
    statLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "600" },
    statValue: { color: colors.text, fontSize: 14, fontWeight: "800", marginTop: 3 },
    card: {
      flexDirection: "row", gap: 12, padding: 10, borderRadius: radius.lg, borderWidth: 1,
      borderColor: colors.border, backgroundColor: colors.card,
    },
    photoWrap: {
      width: photoW, height: Math.round(photoW * 0.75), borderRadius: radius.md, overflow: "hidden",
      backgroundColor: colors.bg, alignItems: "center", justifyContent: "center",
    },
    photo: { width: "100%", height: "100%" },
    badge: {
      position: "absolute", left: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4,
      backgroundColor: "rgba(0,0,0,0.7)", color: "#FFFFFF", fontSize: 9, fontWeight: "800", letterSpacing: 0.5,
    },
    badgeWider: { backgroundColor: "rgba(150,90,0,0.85)" },
    wider: { color: colors.warning, fontSize: 12, lineHeight: 17, fontWeight: "600" },
    cardBody: { flex: 1, gap: 6, minWidth: 0 },
    cardTop: { flexDirection: wide ? "row" : "column", justifyContent: "space-between", gap: wide ? 12 : 2 },
    cardTitle: { flex: wide ? 1 : undefined, color: colors.text, fontSize: 14, fontWeight: "800" },
    cardPrice: { color: colors.text, fontSize: wide ? 17 : 15, fontWeight: "900" },
    specRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    spec: {
      color: colors.textSecondary, fontSize: 11, fontWeight: "600", paddingHorizontal: 7, paddingVertical: 3,
      borderRadius: 6, backgroundColor: colors.bg, overflow: "hidden",
    },
    seller: { color: colors.textSecondary, fontSize: 12 },
    noteLine: { color: colors.text, fontSize: 12, fontStyle: "italic", opacity: 0.85 },
    siteLink: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 6 },
    siteLinkTxt: { color: colors.primary, fontSize: 13, fontWeight: "700" },
  });
};

export default LiveListingsResults;
