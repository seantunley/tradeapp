import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { panelConditions } from "@/src/features/submit/options";
import { parseMoneyInput } from "@/src/utils/format";

type Details = Pick<SubmitVehicleVM, "accidentDamage" | "accidentTypes" | "overallCondition" | "paintEvidence" |
  "lastServiceMileage" | "mileage" | "markedPanels" | "reconItems" | "unseen" | "serviceHistory">;
type Check = { step: 3 | 4 | 5; message: string };
const damage = new Set(["Dents", "Scratches", "Cracked", "Broken", "Not working", "Torn", "Needs replacing", "Sidewall damage"]);

// These are comparisons of entered facts only. A respray does not establish an accident.
export function crossChecks(vm: Details, final: boolean): Check[] {
  if (vm.unseen) return [];
  const checks: Check[] = [];
  let damaged = false;
  let respray = false;
  let tyres = 0;
  for (const mark of vm.markedPanels) {
    const conditions = panelConditions(mark);
    damaged ||= conditions.some(state => damage.has(state));
    respray ||= conditions.includes("Resprayed");
    if (mark.panel.endsWith("_tyre") && conditions.includes("Needs replacing") && !mark.recon_zar) tyres++;
  }
  if (tyres && !vm.reconItems.some(line => line.category === "Tyres" && (parseMoneyInput(line.amount) ?? 0) > 0)) {
    checks.push({ step: 3, message: tyres === 1 ? "One tyre needs replacing and has no cost." : tyres + " tyres need replacing and have no cost." });
  }
  if (!final) return checks;
  const mileage = parseMoneyInput(vm.mileage);
  if (vm.serviceHistory !== "No Service History" && mileage !== null && (parseMoneyInput(vm.lastServiceMileage) ?? 0) > mileage) {
    checks.push({ step: 4, message: "The last service mileage is higher than the odometer reading." });
  }
  if (respray && vm.paintEvidence === false) {
    checks.push({ step: 5, message: "A panel is marked resprayed, but paint work is set to No." });
  }
  if (vm.overallCondition === "Excellent") {
    if (damaged) checks.push({ step: 5, message: "Condition is Excellent, but Recon lists damage." });
    if (vm.accidentDamage && vm.accidentTypes.includes("Structural")) {
      checks.push({ step: 5, message: "Check the Excellent rating against the structural damage history." });
    }
  }
  return checks;
}
