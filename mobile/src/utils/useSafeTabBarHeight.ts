// SDK 57 migration (2026-10-06): expo-router 57 forbids direct
// `@react-navigation/*` imports (Metro throws at bundle time, see
// https://docs.expo.dev/router/migrate/sdk-55-to-56/). This project
// doesn't actually mount a Tabs navigator — the hook was only used
// for list-bottom padding against a tab bar that never existed.
//
// Keeping this file as the single place that owns the "safe tab bar
// height" API so the migration is one line per screen (just the
// import source changes). Returns `0` on all platforms.

export function useBottomTabBarHeight(): number {
  return 0;
}

export function useSafeTabBarHeight(): number {
  return 0;
}
