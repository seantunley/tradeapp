import { Ionicons } from "@expo/vector-icons";

// ---------------------------------------------------------------------------
// Home / Landing screen — dealer + admin.
// Video banner at the top, then three tap-to-flip tiles below. Each tile
// cycles through pages on tap (front → point 1 → point 2 → ... → loop).
// ---------------------------------------------------------------------------

// Bundled hero video — client-supplied cinematic (Aug 2026).
// Native (iOS / Android): render the looping H.264 .mp4 via expo-video.
// Web: skip the video entirely and show a clean static TRADE AI logo
//      on a black backdrop. The web preview environment surfaces a
//      transient "6000ms timeout exceeded" font-loading warning while
//      the cinematic buffers, and the client prefers a rock-solid
//      still-image hero on the browser anyway.
export const HERO_VIDEO = require("@/assets/video/hero_v2.mp4");

// Static wordmark is now rendered as pure text via <TradeAppWordmark>,
// so HERO_LOGO isn't needed anymore. Kept the constant name as
// deprecated but null so a future grep for the old asset path still
// lands developers in the right place.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const HERO_LOGO = null;

// Advertising rotation — bundled bitmaps, cycled per-tap.
export const AD_TCS = require("@/assets/brands/ad_tcs.jpeg");

export const AD_SWIFT = require("@/assets/brands/ad_swift.jpeg");

export const AD_MERCEDES = require("@/assets/brands/ad_mercedes.jpeg");

// Lifestyle image for the "Trade with Confidence" hero tile front page.
// Kept for reference — the current implementation uses the full 5-page
// hero cycle (`HERO_TRADE_PAGES` below) instead of this single lifestyle
// still, but we leave the import in place in case we ever revert to
// the older static-image + bullet-points layout.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const HERO_TILE_LIFESTYLE = require("@/assets/brands/hero_lifestyle.jpg");

// Trade-with-Confidence 5-page hero cycle. Each image is a fully
// designed 2:1 landscape composition (dark cinematic photography with
// baked-in title + description on the left, and a UI preview mock on
// the right). We do NOT overlay any text on top of these — the images
// are the whole story. The cycle order matches the customer journey:
//   1. Verified Dealer Network (who's trading)
//   2. Trade with Confidence   (the brand promise)
//   3. Real Market Intelligence (the data)
//   4. Get More Cover          (multi-dealer offers)
//   5. Know the Vehicle        (VIN-linked reports)
export const HERO_TRADE_PAGES: number[] = [
  require("@/assets/brands/hero_tiles/hero_verified_dealer_network.jpg"),
  require("@/assets/brands/hero_tiles/hero_trade_with_confidence.jpg"),
  require("@/assets/brands/hero_tiles/hero_real_market_intelligence.jpg"),
  require("@/assets/brands/hero_tiles/hero_get_more_cover.jpg"),
  require("@/assets/brands/hero_tiles/hero_know_the_vehicle.jpg"),
];

// Note: the "Earn Rewards" flip banner was removed at the user's request
// (the rewards content now lives only on the /rewards module). The
// rewards_lifestyle.jpg asset is kept in the repo but no longer imported.

export type PagePoint = { icon?: keyof typeof Ionicons.glyphMap; text: string };

export type PageAd = { image: number | { uri: string }; label?: string };

// A tile has ONE front page + N interior pages OR a `heroes` array
// where every page is a full-bleed hero image (no overlay, no
// front/footer). Bullet points and ad-carousel patterns remain
// supported for backwards compatibility with other tiles.
export type Tile = {
  key: "trade" | "rewards" | "ads";
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
  footer?: string; // Trailing italic line after last bullet
  points?: PagePoint[];
  ads?: PageAd[];
  // Full-bleed hero pages (each image is its own page in the flip cycle).
  // When set, the tile skips the front/footer/points/ads pipeline
  // entirely — the images ARE the tile.
  heroes?: number[];
  frontImage?: number; // Optional lifestyle image behind the front page.
};

export const BASE_TILES: Tile[] = [
  {
    key: "trade",
    icon: "shield-checkmark",
    title: "Trade with Confidence",
    subtitle: "Reduce your risks — tap to see how",
    // Full-bleed cinematic hero cycle. See HERO_TRADE_PAGES above.
    heroes: HERO_TRADE_PAGES,
  },
  {
    key: "ads",
    icon: "megaphone",
    title: "Advertising",
    subtitle: "Featured partners — tap to browse",
    ads: [
      { image: AD_TCS, label: "TheCarScene" },
      { image: AD_SWIFT, label: "Suzuki Swift" },
      { image: AD_MERCEDES, label: "Mercedes-Benz EQS" },
    ],
  },
];

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
export const TILE_HEIGHT_MOBILE = 220;

export const TILE_HEIGHT_WIDE = 260;

export const PAGE_MAX_WIDTH = 1200;
