import { carName, modelName } from "@/src/utils/carName";
import { km } from "../format";

type Car = {
  year_registered?: number | string; year?: number | string; make_name?: string; model_name?: string; derivative_name?: string;
  mileage?: number; dealership_province?: string; company_name?: string;
};

// Keep the catalogue's de-duplication. Split off a derivative only when the resulting two lines
// still read exactly like the full vehicle name (including ambiguous multi-model ranges).
export function sharedName(car: Car) {
  const year = car.year_registered ?? car.year;
  const full = carName(year, car.make_name, car.model_name, car.derivative_name);
  const model = modelName(car.model_name, car.derivative_name, car.make_name);
  const short = carName(year, car.make_name, model);
  return model && short && full.startsWith(short + " ")
    ? { title: short, trim: full.slice(short.length + 1) }
    : { title: full, trim: "" };
}

const line = (s?: string) => s?.replace(/[\r\n*]+/g, " ").trim();

/** Only the vehicle headline, dealer's signature and private link go into the chat. */
export function whatsAppInvite(car: Car, sharer: string, url: string) {
  const { title, trim } = sharedName(car);
  const facts = [car.mileage != null ? km(car.mileage) : "", line(car.dealership_province)].filter(Boolean).join(" · ");
  const signature = [line(sharer), line(car.company_name)].filter(Boolean).join(" · ");
  return [
    "Hi, what cover could you give me on this one?",
    [`*${line(title) || "TradeApp vehicle"}*`, line(trim), facts].filter(Boolean).join("\n"),
    "View the photos, service history and recon estimate on TradeApp. No sign-in needed to view.",
    url,
    "If it’s a fit for your floor, tap *Give cover* or reply here.",
    signature,
    "Private link · Valid for up to 24 hours",
  ].filter(Boolean).join("\n\n");
}
