/** The keyboard focus ring on framed fields, web only (#1132).
 *
 * public/index.html draws the ring on the focused input. Many fields are a bordered frame with a bare input inside it
 * (with an icon, an eye button or an "R"), and there the ring drew a second, smaller box inside the frame. When a
 * borderless input takes focus inside such a frame, the frame is tagged `data-input-frame`; FRAME_CSS then rings the
 * frame and not the input. A field that is its own frame keeps its ring. */

const width = (cs: CSSStyleDeclaration) =>
  Math.max(...[cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map((w) => parseFloat(w) || 0));

/** The element that frames this text input, or null: its direct parent when the input draws no border, the parent
 * does, and the parent is about the input's height (a field, not a card or form that happens to have a border). */
export function frameOf(el: Element | null): HTMLElement | null {
  if (!el || !(el instanceof HTMLElement) || !el.matches("input, textarea")) return null;
  const parent = el.parentElement;
  if (!parent || width(getComputedStyle(el)) > 0 || width(getComputedStyle(parent)) === 0) return null;
  return parent.offsetHeight <= el.offsetHeight + 40 ? parent : null;
}

// Added by the app, not public/index.html: the loading page is kept under 10 KB (pwa.test), and there are no fields
// to focus before the app has loaded.
export const FRAME_CSS = "[data-input-frame]>:is(input,textarea):focus-visible{outline:none!important;box-shadow:none!important}"
  + "[data-input-frame]:has(>:is(input,textarea):focus-visible){outline:2px solid #FAFAFA!important;"
  + "outline-offset:-2px!important;box-shadow:inset 0 0 0 4px #0A0A0A}";

let installed = false;

export function installFocusFrames(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.id = "focus-frames";
  style.textContent = FRAME_CSS;
  document.head.appendChild(style);
  document.addEventListener("focusin", (e) => frameOf(e.target as Element)?.setAttribute("data-input-frame", ""), true);
}
