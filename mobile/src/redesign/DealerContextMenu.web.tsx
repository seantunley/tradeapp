import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { usePathname, useRouter } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ClipboardPaste from "lucide-react-native/icons/clipboard-paste";
import Copy from "lucide-react-native/icons/copy";
import ScanLine from "lucide-react-native/icons/scan-line";
import Scissors from "lucide-react-native/icons/scissors";
import Send from "lucide-react-native/icons/send";
import TextSelect from "lucide-react-native/icons/text-select";

import { toast } from "@/src/components/feedback/toast";
import { body } from "./fonts";
import { C, radius } from "./tokens";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createPortal } = require("react-dom") as { createPortal: (node: React.ReactNode, into: Element) => React.ReactElement };

type TextField = HTMLInputElement | HTMLTextAreaElement;
type Menu = {
  x: number; y: number; path: string;
  dialog: HTMLElement | null; restore: HTMLElement | null;
  field: TextField | null; selection: [number, number] | null; range: Range | null;
};

const margin = 8;
const menuWidth = 216;
const menuSelector = "[data-dealer-context-menu]";

export function DealerContextMenu() {
  const router = useRouter();
  const path = usePathname();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [active, setActive] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const visible = menu?.path === path ? menu : null;

  useEffect(() => {
    const open = (e: MouseEvent | KeyboardEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return;
      const target = e.target;
      if (target.closest(menuSelector)) { e.preventDefault(); return; }
      if (target.closest("[inert],select,input[type=file],input[type=number],input[type=email],[contenteditable=true]")) return;
      e.preventDefault();
      const input = target.closest<TextField>("input,textarea");
      const field = input?.selectionStart != null && !input.disabled ? input : null;
      const selection = field ? [field.selectionStart ?? 0, field.selectionEnd ?? 0] as [number, number] : null;
      const docSelection = document.getSelection();
      const range = !field && docSelection?.rangeCount && !docSelection.isCollapsed ? docSelection.getRangeAt(0).cloneRange() : null;
      const anchor = target.getBoundingClientRect();
      const mouse = e instanceof MouseEvent && (e.clientX || e.clientY);
      setMenu({ x: mouse ? e.clientX : anchor.left, y: mouse ? e.clientY : anchor.bottom, path,
        dialog: target.closest<HTMLElement>("[data-sheet-focus-scope], [role=dialog]"),
        restore: field ?? (document.activeElement as HTMLElement | null), field, selection, range });
    };
    const keyboard = (e: KeyboardEvent) => { if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) open(e); };
    document.addEventListener("contextmenu", open);
    document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("contextmenu", open); document.removeEventListener("keydown", keyboard); };
  }, [path]);

  useEffect(() => {
    if (!visible) return;
    const outside = (e: Event) => { if (e.target instanceof Node && !panel.current?.contains(e.target)) setMenu(null); };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [visible]);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!visible || !element) return;
    const dialog = visible.dialog;
    const bounds = dialog?.getBoundingClientRect();
    const left = Math.max(margin, bounds?.left ?? 0);
    const top = Math.max(margin, bounds?.top ?? 0);
    const right = Math.min(window.innerWidth - margin, bounds?.right ?? Infinity);
    const bottom = Math.min(window.innerHeight - margin, bounds?.bottom ?? Infinity);
    element.style.width = `${Math.min(menuWidth, right - left)}px`;
    element.style.maxHeight = `${bottom - top}px`;
    element.style.left = `${Math.max(left, Math.min(visible.x, right - element.offsetWidth)) - (bounds ? bounds.left + dialog!.clientLeft : 0)}px`;
    element.style.top = `${Math.max(top, Math.min(visible.y, bottom - element.offsetHeight)) - (bounds ? bounds.top + dialog!.clientTop : 0)}px`;
    element.style.visibility = "visible";
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [visible]);

  if (!visible) return null;
  const { dialog, field, range, selection, restore } = visible;
  const editable = !!field && !field.readOnly;
  const selected = !!range || (!!field && !!selection && selection[0] !== selection[1] && field.type !== "password");
  const mac = /Mac/.test(navigator.userAgent);
  const modifier = mac ? "⌘" : "Ctrl+";
  const close = () => {
    setMenu(null);
    if (restore?.isConnected) restore.focus({ preventScroll: true });
    if (field?.isConnected && selection) field.setSelectionRange(...selection);
    if (range?.startContainer.isConnected) {
      const current = document.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
    }
  };
  const edit = async (command: "cut" | "copy" | "paste" | "selectAll") => {
    close();
    if (command === "selectAll" && field) { field.select(); return; }
    if (command !== "paste") {
      if (!document.execCommand(command)) {
        const key = { copy: "C", cut: "X", selectAll: "A" }[command];
        toast.info(`Use ${modifier}${key} to ${command === "selectAll" ? "select all" : command}.`);
      }
      return;
    }
    if (!field) return;
    const value = field.value;
    try {
      const text = await navigator.clipboard.readText();
      if (document.activeElement === field && field.value === value && field.selectionStart === selection?.[0]
          && field.selectionEnd === selection?.[1] && text && !document.execCommand("insertText", false, text)) {
        toast.info(`Use ${modifier}V to paste.`);
      }
    } catch {
      toast.info(`Use ${modifier}V to paste.`);
    }
  };
  const navigate = (target: "/get-cover" | "/cover" | "back") => {
    setMenu(null);
    if (target !== "back") { if (path !== target) router.push(target); return; }
    if (router.canGoBack()) router.back();
    else if (path !== "/") router.push("/");
  };
  const items = [
    { label: "Cut", Icon: Scissors, key: "X", action: () => void edit("cut"), disabled: !editable || !selected },
    { label: "Copy", Icon: Copy, key: "C", action: () => void edit("copy"), disabled: !selected },
    { label: "Paste", Icon: ClipboardPaste, key: "V", action: () => void edit("paste"), disabled: !editable },
    { label: "Select all", Icon: TextSelect, key: "A", action: () => void edit("selectAll") },
    ...(dialog ? [] : [
      { label: "Get cover", Icon: ScanLine, action: () => navigate("/get-cover"), divider: true },
      { label: "Give cover", Icon: Send, action: () => navigate("/cover") },
      { label: "Back", Icon: ArrowLeft, action: () => navigate("back"), disabled: path === "/" && !router.canGoBack() },
    ]),
  ];

  return createPortal(
    <div ref={panel} role="menu" aria-label="TradeApp actions" data-dealer-context-menu data-testid="dealer-context-menu"
      style={{ ...styles.menu, position: dialog ? "absolute" : "fixed" }}
      onKeyDown={e => {
        if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close(); return; }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
          : (at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      }}>
      {items.map(({ label, Icon, key, action, disabled, divider }) => (
        <React.Fragment key={label}>
          {divider ? <div role="separator" style={styles.divider} /> : null}
          <button type="button" role="menuitem" tabIndex={-1} disabled={disabled} onClick={action}
            onFocus={() => setActive(label)} onPointerEnter={e => e.currentTarget.focus({ preventScroll: true })}
            style={{ ...styles.item, ...(active === label && !disabled ? styles.active : {}), opacity: disabled ? 0.45 : 1 }}>
            <Icon size={16} color={C.paper} aria-hidden />
            <span>{label}</span>
            {key ? <span style={styles.key} aria-hidden>{modifier}{key}</span> : null}
          </button>
        </React.Fragment>
      ))}
    </div>, dialog ?? document.body,
  );
}

const styles: Record<string, CSSProperties> = {
  menu: { zIndex: 1100, visibility: "hidden", boxSizing: "border-box", padding: 5, overflowY: "auto", border: `1px solid ${C.fog}`,
    borderRadius: radius.nav, background: C.ink, boxShadow: "0 10px 26px rgba(0,0,0,.45)", overscrollBehavior: "contain" },
  item: { appearance: "none", width: "100%", display: "flex", alignItems: "center", gap: 10, minHeight: 34, padding: "4px 9px",
    color: C.white, background: "transparent", border: 0, borderRadius: radius.plate, textAlign: "left", fontFamily: body(500).fontFamily, fontWeight: 500, fontSize: 13, cursor: "pointer" },
  active: { background: C.slate, outline: `1px solid ${C.fog}`, outlineOffset: -1 },
  key: { marginLeft: "auto", color: C.sand, fontSize: 11 },
  divider: { height: 1, background: C.mist, margin: "4px 3px" },
};
