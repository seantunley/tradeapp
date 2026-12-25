/** A 422 from the server names the fields it refused. The dealer reads which answer to check and on which step, never the
 *  server's own field names or wording (#1536). */
export type RefusedStep = 1 | 2 | 3 | 4 | 5;

const FIELDS: Record<string, [RefusedStep, string]> = {
  license_number: [1, "registration"], vin: [1, "VIN"], engine_number: [1, "engine number"], mileage: [1, "current mileage"],
  year_registered: [1, "year registered"], year_of_production: [1, "year of production"], make: [1, "make"], make_name: [1, "make"],
  model: [1, "model"], model_name: [1, "model"], derivative: [1, "derivative"], derivative_name: [1, "derivative"],
  fuel_type: [1, "fuel type"], transmission: [1, "transmission"], colour: [1, "colour"], body_type: [1, "body type"], province: [1, "province"],
  photos: [2, "photos"],
  marked_panels: [3, "damage and repairs"], reconditioning_items: [3, "reconditioning costs"],
  service_history: [4, "service history"], last_service_date: [4, "last service date"], last_service_mileage: [4, "last service mileage"],
  service_record: [4, "services in the service book"],
  factory_warranty_status: [4, "factory warranty"], maintenance_plan_status: [4, "maintenance plan"], service_plan_status: [4, "service plan"],
  overall_condition: [5, "overall condition"], cosmetic_condition: [5, "cosmetic appearance"], interior_condition: [5, "interior condition"],
  mechanical_condition: [5, "mechanical health"], history_condition: [5, "general condition"], paint_quality: [5, "paint repair quality"],
  paint_evidence: [5, "paint work answer"], accident_damage: [5, "accident damage answer"], accident_damage_types: [5, "type of damage"],
};

const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];

/** What to show for a refused form, or null when `detail` isn't a list of refused fields. */
export function refusedField(detail: unknown): { step: RefusedStep | null; message: string } | null {
  if (!Array.isArray(detail) || !detail.length) return null;
  const known: [RefusedStep, string][] = [];
  for (const entry of detail) {
    const loc: unknown[] = Array.isArray(entry?.loc) ? entry.loc : [];
    const field = loc.map((part) => (typeof part === "string" && Object.hasOwn(FIELDS, part) ? FIELDS[part] : null)).find(Boolean);
    if (field && !known.some(([, name]) => name === field[1])) known.push(field);
  }
  if (!known.length) return { step: null, message: "Some details weren’t accepted. Check each step and try again." };
  const step = Math.min(...known.map(([n]) => n)) as RefusedStep;
  const names = known.filter(([n]) => n === step).map(([, name]) => name);
  return { step, message: `Check the ${list(names)} and try again.` };
}
