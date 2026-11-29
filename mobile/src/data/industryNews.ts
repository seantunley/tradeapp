// Industry news headlines for the dealer web-desktop home-screen ticker.
//
// Source: `TradeApp_Industry_News_Ticker_Handover.zip` (handed over
// 22 Oct 2026), `ticker-headlines.json`. Content is static report
// highlights from the AutoTrader 2026 Mid-Year Car Industry Report
// (Jan–Jun 2026, compared to Jan–Jun 2025 where year-on-year is noted).
//
// Content rules from the brief:
//   • These are dated report highlights, NOT live data. No "LIVE",
//     breaking, flashing dot or current-date timestamp.
//   • Always display `AutoTrader • Jan–Jun 2026` beside the "INDUSTRY
//     NEWS" label.
//   • Preserve `pages[]` for every item so "View all" can cite the
//     source pages.
//   • Items with `enabled: false` are filtered out at render time; if
//     the filtered list is empty, the ticker must render nothing and
//     reclaim its reserved vertical space.
//
// Any future content refresh should replace the dataset and
// `INDUSTRY_NEWS_META` together — do not partially mutate.

export interface TickerHeadline {
  id: string;
  category: string;
  text: string;
  pages: number[];
  note: string | null;
  sortOrder: number;
  enabled: boolean;
}

export interface IndustryNewsMeta {
  source: string;
  period: string;
  comparisonPeriod: string;
  sourcePdfUrl: string | null;
  label: string;
  sourceLabel: string;
  speedPxPerSecond: number;
}

export const INDUSTRY_NEWS_META: IndustryNewsMeta = {
  source: "AutoTrader 2026 Mid-Year Car Industry Report",
  period: "Jan–Jun 2026",
  comparisonPeriod: "Jan–Jun 2025",
  sourcePdfUrl: null,
  label: "INDUSTRY NEWS",
  sourceLabel: "AutoTrader • Jan–Jun 2026",
  speedPxPerSecond: 32,
};

export const INDUSTRY_NEWS: TickerHeadline[] = [
  {
    id: "sales-growth",
    category: "Market",
    text: "Used-car sales rose 8% year-on-year to 195,455 vehicles.",
    pages: [14, 31],
    note: "Sales recorded from AutoTrader's dealership network; not a census of all national transactions.",
    sortOrder: 1,
    enabled: true,
  },
  {
    id: "average-sale",
    category: "Pricing",
    text: "Average used-car selling price: R421,499; average mileage: 70,964 km.",
    pages: [6, 31],
    note: "Sold-vehicle averages; do not confuse with advertised prices.",
    sortOrder: 2,
    enabled: true,
  },
  {
    id: "time-to-sell",
    category: "Stock turn",
    text: "Used cars took an average of 37 days to sell.",
    pages: [18],
    note: "An observed market average, not a guaranteed sale period.",
    sortOrder: 3,
    enabled: true,
  },
  {
    id: "fastest-top-ten",
    category: "Stock turn",
    text: "Among the top 10 best sellers, Hilux and Fortuner sold fastest: 27 days.",
    pages: [37],
    note: "Time-to-sell analysis uses qualifying sales within the top 10 best-selling models, not every model.",
    sortOrder: 4,
    enabled: true,
  },
  {
    id: "top-model",
    category: "Sales",
    text: "Ford Ranger led used-model sales with 11,365 units, ahead of Toyota Hilux.",
    pages: [32],
    note: "All Ranger body types in the model total; do not substitute double-cab-only volume.",
    sortOrder: 5,
    enabled: true,
  },
  {
    id: "top-brand",
    category: "Sales",
    text: "Toyota led used-brand sales with 32,649 vehicles and about 17% share.",
    pages: [31],
    note: "Share refers to recorded used-car sales in this report.",
    sortOrder: 6,
    enabled: true,
  },
  {
    id: "price-ratings",
    category: "Pricing",
    text: "66% of cars sold were rated Great or Fair on AutoTrader's Price Ratings.",
    pages: [31],
    note: "AutoTrader's price-rating categories; not a Trade App valuation or discount claim.",
    sortOrder: 7,
    enabled: true,
  },
  {
    id: "searches",
    category: "Buyer interest",
    text: "BMW led brand searches with 36.26 million, narrowly ahead of Volkswagen.",
    pages: [20],
    note: "Searches indicate interest, not completed sales.",
    sortOrder: 8,
    enabled: true,
  },
  {
    id: "enquiries",
    category: "Buyer intent",
    text: "Volkswagen Polo led model enquiries with 71,588 buyer enquiries.",
    pages: [27, 28],
    note: "Enquiries are a distinct metric from searches, advert views and sales.",
    sortOrder: 9,
    enabled: true,
  },
  {
    id: "suv-share",
    category: "Segments",
    text: "SUVs accounted for 39% of recorded used-car sales.",
    pages: [39],
    note: "Report dataset share, not an independently verified whole-market census.",
    sortOrder: 10,
    enabled: true,
  },
  {
    id: "gauteng-share",
    category: "Regional",
    text: "Gauteng accounted for 56% of recorded used-car sales.",
    pages: [33],
    note: "Rounded provincial share in AutoTrader's recorded sales.",
    sortOrder: 11,
    enabled: true,
  },
  {
    id: "chinese-growth",
    category: "Brand trends",
    text: "Chinese-brand used-car sales grew 57% year-on-year.",
    pages: [15],
    note: "Use the report's brand cohort; exclusions noted on page 15. Growth is not market share.",
    sortOrder: 12,
    enabled: true,
  },
  {
    id: "listing-price",
    category: "Supply",
    text: "Average advertised used-car price reached R440,103, up 3.4% year-on-year.",
    pages: [42],
    note: "Advertised/listed price, not a transaction price; not a matched-vehicle discount measure.",
    sortOrder: 13,
    enabled: true,
  },
  {
    id: "listing-stock",
    category: "Supply",
    text: "Average monthly listed stock increased 7% year-on-year.",
    pages: [42],
    note: "Monthly average stock on AutoTrader; not six-month unique inventory.",
    sortOrder: 14,
    enabled: true,
  },
  {
    id: "nev-sales",
    category: "New energy",
    text: "Used new-energy vehicle sales rose 92% year-on-year to 4,703 units.",
    pages: [45, 46],
    note: "NEV includes hybrids and battery-electric vehicles in the report's used-car dataset.",
    sortOrder: 15,
    enabled: true,
  },
  {
    id: "hybrid-share",
    category: "New energy",
    text: "Hybrids made up 83% of used new-energy vehicle sales.",
    pages: [45],
    note: "83% of NEV sales, not 83% of all used-car sales.",
    sortOrder: 16,
    enabled: true,
  },
  {
    id: "hybrid-leader",
    category: "New energy",
    text: "Toyota Corolla Cross Hybrid led used-hybrid sales with 1,416 units.",
    pages: [47],
    note: "Hybrid version only; do not use the all-powertrain Corolla Cross count.",
    sortOrder: 17,
    enabled: true,
  },
  {
    id: "bev-growth",
    category: "New energy",
    text: "Used battery-electric sales grew 98% year-on-year; Volvo EX30 led model sales.",
    pages: [48, 49],
    note: "Battery-electric vehicles only, excluding hybrids.",
    sortOrder: 18,
    enabled: true,
  },
];

/**
 * Filtered + sorted view used by the ticker. Items with
 * `enabled: false` never appear and the component collapses entirely
 * when this list is empty.
 */
export function getEnabledHeadlines(): TickerHeadline[] {
  return INDUSTRY_NEWS.filter((h) => h.enabled).sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
}
