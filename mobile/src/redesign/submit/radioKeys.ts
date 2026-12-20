import { Platform } from "react-native";

/** On web, tab into the checked choice, then move and select with arrow keys. */
export function radioKeys(selected: boolean) {
  if (Platform.OS !== "web") return {};
  return {
    tabIndex: selected ? 0 as const : -1 as const,
    onKeyDown(event: { key: string; currentTarget: HTMLElement; preventDefault(): void }) {
      const step = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1
        : ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 0;
      if (!step) return;
      const group = event.currentTarget.closest('[role="radiogroup"]');
      const options = Array.from(group?.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])') ?? []);
      const i = options.indexOf(event.currentTarget);
      if (i < 0) return;
      event.preventDefault();
      const next = options[(i + step + options.length) % options.length];
      next.focus();
      next.click();
    },
  };
}
