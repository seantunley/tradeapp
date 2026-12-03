/** VIN reports: the checks before an order is sent (the same as today's form). */
export const CARTRUST = "kredo_cartrust";

/** What the order form is missing as [title, message], or null when it can be sent. */
export function missing(f: { vin: string; make: string; pick: string | null; plate: string; km: string }) {
  if (f.vin.trim().length < 6) return ["VIN required", "Enter or scan a valid VIN before ordering a report."];
  if (!f.make) return ["Make required", "Choose the vehicle's make."];
  if (!f.pick) return ["Report required", "Choose a report."];
  if (f.pick === CARTRUST && f.plate.replace(/\s+/g, "").length < 4) return ["Registration required", "Enter the licence plate: the ownership report needs it to find the NaTIS record."];
  if (f.pick === CARTRUST && !(Number(f.km.replace(/\D/g, "")) > 0)) return ["Mileage required", "Enter the current odometer reading in km."];
  return null;
}
