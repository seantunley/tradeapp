/**
 * The warning when the car picked doesn't match its VIN (#1044). The server compares them (core/vin_match.py): make
 * and year when the dealer leaves the first step, before the TransUnion lookup is paid for with a wrong year, and the
 * model too at Submit, once that lookup has named the car. The dealer can always carry on; the server records it.
 */
import { apiFetch } from "@/src/api";
import type { Dialog } from "@/src/components/feedback/dialog";
import { isVin, typedVin } from "@/src/utils/vin";

const WAIT_MS = 4000; // a check that takes longer is left out: it never holds the dealer up

/** `dealership`: the dealership the car is for, as the TransUnion lookup and the submit name it (X-Dealership-Id).
 *  `quoteId`: the TransUnion value the dealer accepted, at the last check. The server compares the model with that
 *  dealership's lookup, or that quote, so the dealer sees what it will record. */
export type PickedCar = { vin: string | null; make: string | null; model: string | null; year: number | null; manual: boolean;
  dealership?: string | null; quoteId?: string | null };

async function ask(car: PickedCar): Promise<{ field: string; text: string }[]> {
  if (!isVin(car.vin) || !car.make || !car.model || !car.year) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r: any = await Promise.race([
      apiFetch("/api/vehicles/vin-check", { method: "POST", headers: car.dealership ? { "X-Dealership-Id": car.dealership } : undefined,
        body: JSON.stringify({ vin: typedVin(car.vin), make: car.make, model: car.model, year_of_production: car.year,
          manual_entry: car.manual, ...(car.quoteId ? { tu_quote_id: car.quoteId } : {}) }) }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), WAIT_MS); }),
    ]);
    return Array.isArray(r?.problems)
      ? r.problems.filter((p: any) => typeof p?.text === "string" && !!p.text).map((p: any) => ({ field: String(p.field ?? ""), text: p.text as string }))
      : [];
  } catch {
    return []; // the check is a help, never a gate
  } finally {
    clearTimeout(timer);
  }
}

/** "ok": nothing to warn about. "skipped": the dealer saw the warning and carried on, now or earlier for the very same
 *  difference (`seen` remembers those). "back": the dealer wants to fix it. */
export async function checkVin(car: PickedCar, seen: Set<string>, dialog: Pick<Dialog, "confirm">): Promise<"ok" | "skipped" | "back"> {
  const found = await ask(car);
  if (!found.length) return "ok";
  const texts = found.map((p) => p.text);
  // What was seen is for this car and this dealership; a model warning is also for its evidence, the accepted quote.
  // Make and year come from the VIN and the picks alone, so they are not asked again at Submit after the first step.
  const keys = found.map((p) => `${typedVin(car.vin)}|${car.dealership ?? ""}|${p.field === "model" ? car.quoteId ?? "" : ""}|${p.field}|${p.text}`);
  if (keys.some((k) => !seen.has(k))) {
    const on = await dialog.confirm({
      title: "The VIN doesn’t match this car",
      message: `${texts.join("\n")}\n\nGo back and fix it, or continue if you are sure. If you continue, it is recorded.`,
      confirmLabel: "Continue anyway", cancelLabel: "Go back",
    });
    if (!on) return "back";
    keys.forEach((k) => seen.add(k));
  }
  return "skipped";
}
