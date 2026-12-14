/** The authenticator setup endpoint emits a square viewBox and a single dark path of horizontal
 * runs. Only that geometry goes to the renderer. No XML parser, selector, callback or external URL.
 * A changed or missing format leaves the existing manual setup key available. */
export function qrGeometry(xml?: string | null) {
  if (typeof xml !== "string" || xml.length > 131_072) return null;
  const root = /^<svg\b([^<>]*)>((?:<path\b[^<>]*\/>\s*){1,2})<\/svg>$/.exec(xml.trim());
  if (!root || /\s(?:style|class|id|on\w+|href|transform)=/i.test(xml)) return null;
  const box = /\sviewBox="0 0 (\d{2,3}) (\d{2,3})"/.exec(root[1]);
  if (!box || box[1] !== box[2]) return null;
  // A full QR symbol has 21..177 modules, with a two-module border on each side.
  const size = Number(box[1]);
  if (size < 25 || size > 181 || (size - 25) % 4) return null;
  const dark = root[2].split("<path").filter(tag => /\sstroke="#000"/.test(tag));
  if (dark.length !== 1) return null;
  const d = /\sd="([^"]+)"/.exec(dark[0])?.[1];
  if (!d || !/^M\d{1,3} \d{1,3}\.5h\d{1,3}(?:m-?\d{1,3} \d{1,3}h\d{1,3})*$/.test(d)) return null;
  return { viewBox: "0 0 " + size + " " + size, d };
}
