/** Get cover's small rules (app.js vScan, its `vincheck` handler and the Current covers table). */
import { isVin, typedVin, VIN_RULE } from "@/src/utils/vin";

/** The "Enter it yourself" check: the VIN typed so far (as the shared rule reads it, #456), a hint under it, and whether
 * Continue may go on. A registration on its own (5 characters or more) goes on; a VIN must pass the one VIN rule. */
export function vinCheck(reg: string, typed: string) {
  const vin = typedVin(typed); // shown and handed on only in this canonical form, and only once the raw text passes
  const bad = /[IOQ]/i.test(vin);
  const ok = (!vin && reg.trim().length >= 5) || isVin(typed); // the raw text is what is judged (#456)
  const odd = /[^A-Z0-9]/.test(vin); // anything but plain letters and digits (accents, "ß", punctuation)
  const hint = bad ? "VINs never use I, O or Q. Check for 1 and 0." : odd ? VIN_RULE : vin.length ? `${vin.length} of 17 characters` : "";
  return { vin, ok, hint, error: bad || odd || vin.length > 17 || (vin.length === 17 && !ok) };
}

/** The Live feed column: "6d 0h left" until the car leaves the live feed (#454), then "Out of the feed". */
export function feedLeft(until: string | null | undefined, now = Date.now()): string {
  const t = until ? Date.parse(until) : NaN;
  if (Number.isNaN(t)) return "—";
  if (t <= now) return "Out of the feed";
  const h = Math.floor((t - now) / 3_600_000);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h left` : `${h}h left`;
}

/** The Status column (app.js ST): still being valued, or ready to sell. */
export const STATUS = { await: ["Awaiting valuation", "dim"], decide: ["Ready to sell", "amber"] } as const;

/** "082 ••• 0142": the phone the scan link goes to, masked. */
export const maskPhone = (p: string) => { const d = p.replace(/\D/g, ""); return d.length >= 7 ? `${d.slice(0, 3)} ••• ${d.slice(-4)}` : ""; };
