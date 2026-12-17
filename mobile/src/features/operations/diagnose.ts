import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { Report } from "./Diagnostics";

export function diagnose(area: "operations" | "billing" | "security"): Promise<Report> {
  return apiFetch("/api/operations/diagnostics/" + area, { method: "POST", generation: authGeneration() });
}
