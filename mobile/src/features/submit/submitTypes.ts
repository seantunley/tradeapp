

/** The services in the car's service book, of those due every `interval_km` from `first_km` on, or from `interval_km`
 *  itself when there is no `first_km` (#1569). */
export type ServiceRecord = { interval_km: number; first_km?: number; done: number[] };

export type WarrantyStatus = "active" | "expired" | null;

export type DraftRow = { id: string; label?: string; updated_at?: string; data?: any };
