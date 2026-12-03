// Whether the app is in front of the user: the native app is in the foreground, or the browser tab is the visible
// one (React Native Web maps the page's visibility onto AppState). Timers that refresh data use this so they do no
// work, and make no requests, while nobody can see the result.
import { AppState } from "react-native";

export function isAppVisible(): boolean {
  return AppState.currentState !== "background" && AppState.currentState !== "inactive";
}

/** Calls `onVisible` each time the app or tab comes back to the front. Returns a function that stops listening. */
export function onAppVisible(onVisible: () => void): () => void {
  let wasVisible = isAppVisible();
  const sub = AppState.addEventListener("change", () => {
    const visible = isAppVisible();
    if (visible && !wasVisible) onVisible();
    wasVisible = visible;
  });
  return () => sub.remove();
}
