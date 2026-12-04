/**
 * Dialogs: questions and messages in TradeAPP's own themed pop-up, never the browser's alert/confirm/prompt boxes
 * (#252). Awaited: `if (await dialog.confirm({ title: "Delete draft?", destructive: true }))`. In a screen, use
 * `useDialog()`: its dialogs are cancelled when the screen goes. DialogHost (app/_layout.tsx) shows them one at a
 * time, in order.
 *
 * alert and confirm use the platform's own Alert on iOS and Android, like Alert.alert there; on the web they use the
 * themed pop-up (app/_layout.tsx routes Alert.alert there too). prompt and open are the themed pop-up everywhere.
 * Escape (web) and back (Android) cancel: confirm gives false, prompt null, choose -1.
 *
 * Every dialog belongs to the session generation it was opened in (src/context/authGeneration.ts): when the
 * credentials change (sign-in, sign-out, a revoked session, a dealership switch; also A → B → A) every open or queued
 * dialog is closed as cancelled, held ones too, and an answer or Alert.alert callback that comes after the change
 * counts as cancelled: nothing it would have run runs.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Platform } from "react-native";

import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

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
type Render<T> = (close: (value: T) => void, hold: (on: boolean) => void) => ReactNode;
type Spec =
  | { kind: "choice"; title: string; message?: string; buttons: DialogButton[] }
  | ({ kind: "prompt" } & PromptOptions)
  | { kind: "custom"; title: string; render: Render<any> };
type Owner = object;
export type DialogEntry = Spec & {
  id: number; cancel: unknown; held: boolean; generation: number; owner?: Owner; resolve: (value: any) => void;
};

let queue: DialogEntry[] = [];
let nextId = 1;
const gone = new WeakSet<Owner>(); // screens that have unmounted
const listeners = new Set<(entry: DialogEntry | null) => void>();
const emit = () => listeners.forEach((fn) => fn(queue[0] ?? null));
const live = (g: number, owner?: Owner) => g === authGeneration() && !(owner && gone.has(owner));

/** Closes every dialog matching `drop` as cancelled. */
function dropWhere(drop: (d: DialogEntry) => boolean) {
  const dropped = queue.filter(drop);
  if (!dropped.length) return;
  queue = queue.filter((d) => !drop(d));
  emit();
  dropped.forEach((d) => d.resolve(d.cancel));
}

// A new session generation (sign-in, sign-out, a lost session, a dealership switch) closes them all, held ones too,
// at the moment the credentials change, before any request can go out with the new ones.
subscribeAuthGeneration(() => dropWhere(() => true));

function show<T>(spec: Spec, cancel: T, owner?: Owner): Promise<T> {
  if (owner && gone.has(owner)) return Promise.resolve(cancel);
  return new Promise((resolve) => {
    queue = [...queue, { ...spec, id: nextId++, cancel, held: false, generation: authGeneration(), owner, resolve }];
    emit();
  });
}

/** Closes a dialog with its answer (DialogHost's buttons); an answer from an old session counts as cancelled. */
export function closeDialog(id: number, value: unknown) {
  const entry = queue.find((d) => d.id === id);
  if (!entry) return;
  queue = queue.filter((d) => d !== entry);
  emit();
  entry.resolve(live(entry.generation, entry.owner) ? value : entry.cancel);
}

/** Escape / back: ignored while the dialog holds itself open (a request in flight). */
export function cancelDialog(id: number) {
  const entry = queue.find((d) => d.id === id);
  if (entry && !entry.held) closeDialog(id, entry.cancel);
}

/** For `hold`: DialogHost passes it to custom content. */
export function holdDialog(id: number, on: boolean) {
  const entry = queue.find((d) => d.id === id);
  if (entry) entry.held = on;
}

export function subscribeDialog(fn: (entry: DialogEntry | null) => void): () => void {
  listeners.add(fn);
  fn(queue[0] ?? null);
  return () => {
    listeners.delete(fn);
  };
}

function bound(owner?: Owner) {
  /** The index of the button pressed, or -1 when dismissed (or answered after the session or screen changed). */
  const choose = (title: string, message: string | undefined, buttons: DialogButton[]): Promise<number> => {
    if (Platform.OS === "web") return show({ kind: "choice", title, message, buttons }, -1, owner);
    const asked = authGeneration();
    return new Promise((resolve) => Alert.alert(title, message,
      buttons.map((b, i) => ({ text: b.label, style: b.style, onPress: () => resolve(live(asked, owner) ? i : -1) })),
      { cancelable: true, onDismiss: () => resolve(-1) }));
  };
  return {
    choose,
    alert: async (title: string, message?: string) => {
      await choose(title, message, [{ label: "OK" }]);
    },
    /** True only if confirmed in the session it was asked in, and that session is still current when this resolves.
     * For a change that follows, pass the generation taken before asking to apiFetch (`{ generation }`). */
    confirm: async ({ title, message, confirmLabel = "OK", cancelLabel = "Cancel", destructive }:
      { title: string; message?: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean }) => {
      const asked = authGeneration();
      const i = await choose(title, message, [
        { label: cancelLabel, style: "cancel" },
        { label: confirmLabel, style: destructive ? "destructive" : "default" },
      ]);
      return i === 1 && live(asked, owner);
    },
    /** The text entered, or null when cancelled (or the session changed by the time it resolves). */
    prompt: async (options: PromptOptions) => {
      const asked = authGeneration();
      const text = await show<string | null>({ kind: "prompt", ...options }, null, owner);
      return live(asked, owner) ? text : null;
    },
    /** A pop-up with its own content (a form): `render(close, hold)`; `hold(true)` keeps Escape/back from closing it. */
    open: <T>(title: string, render: Render<T>, cancel: T) => show<T>({ kind: "custom", title, render }, cancel, owner),
  };
}

export type Dialog = ReturnType<typeof bound>;
export const dialog: Dialog = bound();

/** `dialog` for a screen: its dialogs are closed as cancelled when the screen unmounts, and late answers ignored. */
export function useDialog(): Dialog {
  const [owner] = useState<Owner>(() => ({}));
  useEffect(() => {
    gone.delete(owner);
    return () => {
      gone.add(owner);
      dropWhere((d) => d.owner === owner);
    };
  }, [owner]);
  return useMemo(() => bound(owner), [owner]);
}

/** Alert.alert on the web (set in app/_layout.tsx): every button shown, the pressed one's onPress run. Escape runs the
 * cancel button (or a lone non-destructive button, as closing a message), otherwise options.onDismiss. Nothing runs
 * when the session changed first. */
export const webAlert: typeof Alert.alert = (title, message, buttons, options) => {
  const list = buttons?.length ? buttons : [{ text: "OK" }];
  const asked = authGeneration();
  void show({ kind: "choice", title, message, buttons: list.map((b) => ({ label: b.text ?? "OK", style: b.style })) }, -1)
    .then((i) => {
      if (asked !== authGeneration()) return;
      const lone = list.length === 1 && list[0].style !== "destructive" ? list[0] : undefined;
      const pressed = i >= 0 ? list[i] : list.find((b) => b.style === "cancel") ?? lone;
      if (pressed) pressed.onPress?.();
      else options?.onDismiss?.();
    });
};
