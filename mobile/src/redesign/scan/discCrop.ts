/** The square around the scan screen's circle, in an image's own pixels: what the web camera reads (#240) and what
 * the app's Capture sends (#269). */
import type { DiscCircle } from "./WebDiscCamera";

const MARGIN = 1.4; // the crop reaches this far past the circle: a disc a little off-centre or too close still fits
const MIN_SIDE = 1400; // a smaller crop is enlarged to this

/** The pixels around `c` for an image vw×vh shown with object-fit: cover in a w×h box, and the size to draw them at
 * (never shrunk). */
export function discCrop(vw: number, vh: number, w: number, h: number, c: DiscCircle) {
  const s = Math.max(w / vw, h / vh);
  const cx = (c.x - (w - vw * s) / 2) / s, cy = (c.y - (h - vh * s) / 2) / s, half = (c.r * MARGIN) / s;
  const x = Math.max(0, cx - half), y = Math.max(0, cy - half);
  const cw = Math.min(vw, cx + half) - x, ch = Math.min(vh, cy + half) - y;
  const k = Math.max(1, MIN_SIDE / Math.max(cw, ch));
  return { x, y, w: cw, h: ch, outW: Math.round(cw * k), outH: Math.round(ch * k) };
}
