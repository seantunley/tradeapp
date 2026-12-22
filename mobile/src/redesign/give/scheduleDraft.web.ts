// eslint-disable-next-line @typescript-eslint/no-require-imports
const { flushSync } = require("react-dom") as { flushSync: (fn: () => void) => void };

export function scheduleDraft(show: () => void, signal: AbortSignal) {
  // Give session preparation and fetch the current task. Commit the editor in
  // the next task without yielding halfway through mounting the focused sheet.
  setTimeout(() => {
    if (!signal.aborted) flushSync(show);
  }, 0);
}
