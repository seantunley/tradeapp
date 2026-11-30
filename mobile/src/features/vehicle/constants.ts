

// Keep in sync with SCAN_* keys in /app/frontend/app/(app)/scan.tsx.
export const SCAN_BUFFER_KEY = "app.scan.buffer";

export const SCAN_PARSED_KEY = "app.scan.parsed";

export const SCAN_PHOTO_KEY = "app.scan.photo";

// Fix 4 — Brand logos for the web-only Check Live Listings buttons.
// Existing asset files; no new files added. Referenced only inside the
// Platform === "web" && width >= 1024 branch so the native tree never
// touches these imports or renders them.
export const WEB_AUTOTRADER_LOGO = require("@/assets/brands/autotrader.png");

export const WEB_WEBUYCARS_LOGO = require("@/assets/brands/webuycars.png");

// Brand mark for the web-desktop dealer "TransUnion Values" card header.
// Dave-supplied black-on-transparent raster of the TransUnion wordmark
// (Oct 2026 design handover: TradeApp hero and TransUnion pack).
// Rendered on the charcoal TU card via `filter: brightness(0) invert(1)`
// to appear white without a white tile backing — the filter is applied
// to this logo only, nowhere else. Referenced only inside the
// Platform === "web" && width >= 1024 && !isAdmin branch — the native
// tree never evaluates this import.
export const WEB_TRANSUNION_LOGO = require("@/assets/vendor-logos/transunion-wordmark.png");
