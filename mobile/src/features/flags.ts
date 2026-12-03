/**
 * Feature flags, read once at build time from public settings (Metro inlines `process.env.EXPO_PUBLIC_*`).
 *
 * TRADE_FLOW_REDESIGN (docs/design/README.md): the redesigned trade flow, built one step of the README's build order
 * at a time. Off unless EXPO_PUBLIC_TRADE_FLOW_REDESIGN is "true", so hosted builds keep today's screens until the
 * owner switches it on. Locally: add it to mobile/.env and restart `npm run dev`.
 */
export const TRADE_FLOW_REDESIGN = process.env.EXPO_PUBLIC_TRADE_FLOW_REDESIGN === "true";
