/**
 * Dialogs: questions and messages in TradeAPP's own themed pop-up, never the browser's alert/confirm/prompt boxes
 * (#252). Callable from anywhere and awaited: `if (await dialog.confirm({ title: "Delete draft?", destructive: true }))`.
 * DialogHost (mounted once in app/_layout.tsx) shows them one at a time, in order.
 *
 * alert and confirm use the platform's own Alert on iOS and Android, like Alert.alert there; on the web they use the
 * themed pop-up (app/_layout.tsx routes Alert.alert there too). prompt and open are the themed pop-up everywhere.
 * Escape (web) and back (Android) cancel: confirm gives false, prompt null, choose -1.
 */
import type { ReactNode } from "react";
import { Alert, Platform } from "react-native";

export type DialogButton = { label: string; style?: "default" | "cancel" | "destructive" };
export type PromptOptions = {
  title: string;
  message?: string;
  /** Masked input (passwords, codes), with a show/hide button. */
  secure?: boolean;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};
type Spec =
  | { kind: "choice"; title: string; message?: string; buttons: DialogButton[] }
  | ({ kind: "prompt" } & PromptOptions)
  | { kind: "custom"; title: string; render: (close: (value: any) => void, hold: (on: boolean) => void) => ReactNode };
export type DialogEntry = Spec & { id: number; cancel: unknown; held: boolean; resolve: (value: any) => void };

let queue: DialogEntry[] = [];
let nextId = 1;
const listeners = new Set<(entry: DialogEntry | null) => void>();
const emit = () => listeners.forEach((fn) => fn(queue[0] ?? null));

function show<T>(spec: Spec, cancel: T): Promise<T> {
  return new Promise((resolve) => {
    queue = [...queue, { ...spec, id: nextId++, cancel, held: false, resolve }];
    emit();
  });
}

/** Closes a dialog with its answer (DialogHost's buttons, Escape and back). */
export function closeDialog(id: number, value: unknown) {
  const entry = queue.find((d) => d.id === id);
  if (!entry) return;
  queue = queue.filter((d) => d !== entry);
  emit();
  entry.resolve(value);
}

/** Escape / back: ignored while the dialog holds itself open (a request in flight). */
export function cancelDialog(id: number) {
  const entry = queue.find((d) => d.id === id);
  if (entry && !entry.held) closeDialog(id, entry.cancel);
}

export function subscribeDialog(fn: (entry: DialogEntry | null) => void): () => void {
  listeners.add(fn);
  fn(queue[0] ?? null);
  return () => {
    listeners.delete(fn);
  };
}

/** The index of the button pressed, or -1 when dismissed. */
function choose(title: string, message: string | undefined, buttons: DialogButton[]): Promise<number> {
  if (Platform.OS !== "web") {
    return new Promise((resolve) => Alert.alert(title, message,
      buttons.map((b, i) => ({ text: b.label, style: b.style, onPress: () => resolve(i) })),
      { cancelable: true, onDismiss: () => resolve(-1) }));
  }
  return show({ kind: "choice", title, message, buttons }, -1);
}

export const dialog = {
  choose,
  alert: async (title: string, message?: string) => {
    await choose(title, message, [{ label: "OK" }]);
  },
  confirm: async ({ title, message, confirmLabel = "OK", cancelLabel = "Cancel", destructive }:
    { title: string; message?: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean }) =>
    (await choose(title, message, [
      { label: cancelLabel, style: "cancel" },
      { label: confirmLabel, style: destructive ? "destructive" : "default" },
    ])) === 1,
  /** The text entered, or null when cancelled. */
  prompt: (options: PromptOptions) => show<string | null>({ kind: "prompt", ...options }, null),
  /** A pop-up with its own content (a form): `render(close, hold)`; `hold(true)` keeps Escape/back from closing it. */
  open: <T>(title: string, render: (close: (value: T) => void, hold: (on: boolean) => void) => ReactNode, cancel: T) =>
    show<T>({ kind: "custom", title, render }, cancel),
};

/** For `hold`: DialogHost passes it to custom content. */
export function holdDialog(id: number, on: boolean) {
  const entry = queue.find((d) => d.id === id);
  if (entry) entry.held = on;
}

/** Alert.alert on the web (set in app/_layout.tsx): every button shown, the pressed one's onPress run. Escape runs the
 * cancel button (or the only button, as closing a message), otherwise options.onDismiss. */
export const webAlert: typeof Alert.alert = (title, message, buttons, options) => {
  const list = buttons?.length ? buttons : [{ text: "OK" }];
  void show({ kind: "choice", title, message, buttons: list.map((b) => ({ label: b.text ?? "OK", style: b.style })) }, -1)
    .then((i) => {
      const pressed = i >= 0 ? list[i] : list.find((b) => b.style === "cancel") ?? (list.length === 1 ? list[0] : undefined);
      if (pressed) pressed.onPress?.();
      else options?.onDismiss?.();
    });
};
