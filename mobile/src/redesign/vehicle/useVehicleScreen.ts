/** Everything the redesigned vehicle screen shows, from the existing vehicle view model (data and actions unchanged). */
import { useMemo, useState } from "react";

import { availableReportTypes } from "@/src/components/vehicle/VinLinkedReportsCard";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { tuFigures } from "@/src/features/vehicle/tuAnswer";
import { needsSubmissionCheck, submissionStatusOf, SUBMISSION_STATUS } from "../carStatus";
import { km, parseRand, rand } from "../format";
import {
  conditionLabel, isOpen, liveCovers, marketLine, metaLine, ownershipNote, recordedOutcome, serviceLabel, stageOf, steps,
  titleOf,
  validLine, valuationOf, type Cover,
} from "./model";
import type { ReportRow } from "./Tabs";
import { useMarket } from "./useMarket";
import { useOutcome } from "./useOutcome";
import { useOutcomeSheet } from "./useOutcomeSheet";
import { useExternalCovers } from "./useExternalCovers";

const BADGE: Record<string, string> = { kredo_vin_history: "VIN", kredo_cartrust: "OWN" };
const SUB: Record<string, string> = {
  kredo_vin_history: "Accident and claim records for this VIN",
  kredo_cartrust: "Registered ownership history",
};

function usePriceDraft(saved: number | null, persist: (amount: number | null) => Promise<boolean>) {
  const [draft, setDraft] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  return {
    text: draft ?? (saved != null ? rand(saved) : ""),
    onChange: setDraft,
    reset: () => setDraft(null),
    dirty: draft != null && parseRand(draft) !== saved,
    flash: flash && draft == null, // "Saved" never stands over a newer amount
    save: async () => {
      if (draft == null || !await persist(parseRand(draft))) return false;
      setDraft((now) => (now === draft ? null : now)); // typed on while it saved: that amount is still to be saved (#1499)
      setFlash(true);
      setTimeout(() => setFlash(false), 1400);
      return true;
    },
    saved,
  };
}

export function useVehicleScreen(view: VehicleDetailView, desk: boolean) {
  const v = view as any;
  const sub = v.sub;
  const covers: Cover[] = useMemo(() => liveCovers(v.coverOffers || []), [v.coverOffers]);
  const decided = sub?.deal?.done != null;
  const standing = decided ? covers.filter(c => c.status !== "declined" && c.status !== "cancelled")
    : covers.filter(isOpen);
  const stage = stageOf(sub, covers.length);
  const valuation = valuationOf(sub);
  const outcome = useOutcome(sub, v.setSub, covers, v.loadCoverOffers);
  const external = useExternalCovers(sub, !!v.canEditDealerOffer, v.coversLoadedAt); // managers only; the server checks it too
  // This page counts what its list shows. The highest takes an external cover only once its dealer has confirmed it.
  const coverCount = (decided ? v.totalCoverOffers ?? covers.length : v.openCoverCount ?? standing.length) + external.items.length;
  const prices = [standing[0]?.price_zar, ...external.items.filter(c => c.phase === "matched").map(c => c.amount)].filter(n => n != null);
  const highest: number | undefined = prices.length ? Math.max(...prices) : undefined;
  // Both kinds of cover have been read, so a change after this is news (Moving) and not the page filling in.
  const highestKnown = !!v.coversLoadedAt && (!external.manager || external.loaded || external.error);
  const sheet = useOutcomeSheet(outcome); // above the layouts: a resize keeps the dialog and its draft (review on #506)
  // Keep the same search alive across collapse/reopen, but never start it for another car on a phone.
  const [marketCar, setMarketCar] = useState<string | null>(null);
  const market = useMarket(sub, desk || (!!sub?.id && marketCar === sub.id));
  const [trustReportOpen, setTrustReportOpen] = useState(false);
  const [ownershipOpen, setOwnershipOpen] = useState(false);
  const deal = sub?.deal ?? {};
  const savedOffer: number | null = deal.dealer_offer_zar ?? sub?.dealer_offer_zar ?? null;
  const offer = usePriceDraft(savedOffer, outcome.saveOffer);
  const openTrustReport = () => setTrustReportOpen(true);

  const reportRows: ReportRow[] = useMemo(() => {
    const ordered: Set<string> = v.orderedReportTypes;
    const gate = (f: () => void) => () => (v.canOrderReports ? f() : v.showNoManagerAlert());
    const rows: ReportRow[] = availableReportTypes(sub, v).map((type) => {
      const existing = (sub.report_orders || []).find((r: any) => r.type === type);
      const name = type === "outvin_spec" && v.outvinReportLabel ? v.outvinReportLabel : v.REPORT_CATALOG[type]?.name ?? type;
      const delivered = existing?.status === "delivered";
      return {
        key: type, badge: BADGE[type] ?? "OPT", title: name, sub: SUB[type] ?? "Factory options for this VIN", ready: delivered,
        cta: delivered ? "View" : ordered.has(type) ? "Ordered" : v.orderingReportType === type ? "Ordering…" : "Order",
        disabled: (ordered.has(type) && !delivered) || v.orderingReportType === type,
        onPress: delivered ? () => v.setViewingReport(existing) : gate(() => v.setConfirmReport({ type, name })),
      };
    });
    if (sub.vin && sub.vin.trim() && sub.vin.toUpperCase() !== "TBC") {
      const ct = v.cartrust;
      const delivered = ct?.status === "completed";
      const scheduled = ct?.ownership_stage === "scheduled";
      const unconfirmed = !!ct?.ownership_unconfirmed;
      const outstanding = !ct?.can_reorder && (unconfirmed || scheduled || ct?.ownership_stage === "processing" || ct?.status === "pending");
      rows.push({
        key: "kredo_cartrust", badge: "OWN", title: "Ownership report", sub: ownershipNote(ct) ?? SUB.kredo_cartrust,
        ready: delivered,
        cta: delivered ? "View" : unconfirmed ? "Checking" : scheduled ? "Scheduled" : outstanding ? "Ordered" : ct?.can_reorder ? "Order again" : "Order",
        disabled: !delivered && (outstanding || v.cartrustArriving || v.cartrustLoading),
        onPress: delivered ? gate(() => setOwnershipOpen(true))
          : gate(() => v.setConfirmReport({ type: "kredo_cartrust", name: v.REPORT_CATALOG.kredo_cartrust.name })),
      });
    }
    rows.push({ key: "pdf", badge: "PDF", title: "Trust Report", sub: v.cartrustArriving ? "In progress: the vehicle history is still arriving" : "Condition, tyre estimate and purchased reports",
      cta: v.cartrustArriving ? "In progress" : "Open", disabled: v.cartrustArriving, onPress: openTrustReport });
    return rows;
  }, [sub, v]);

  const cond = conditionLabel(sub);
  return {
    v, sub, covers, coverCount, highest, highestKnown, coverActivity: view.coverActivity ?? null, stage, statusBadge: SUBMISSION_STATUS[submissionStatusOf(sub)],
    needsCheck: needsSubmissionCheck(sub), valuation, outcome, external, sheet, market, reportRows,
    requestMarket: () => setMarketCar(sub?.id ?? null),
    trustReportOpen, openTrustReport, closeTrustReport: () => setTrustReportOpen(false), historyArriving: !!v.cartrustArriving,
    ownershipOpen: ownershipOpen && !!v.canOrderReports, closeOwnership: () => setOwnershipOpen(false),
    title: titleOf(sub),
    reference: sub?.reference ?? "",
    meta: metaLine(sub),
    marketLine: marketLine(sub),
    // TransUnion values to show as current; after a no-price answer, its note and the older price labelled (#571)
    tu: tuFigures(sub, rand),
    track: steps(sub, covers, stage),
    validLine: validLine(sub),
    committed: recordedOutcome(sub, covers),
    canEdit: !!v.canEditDealerOffer,
    condition: cond,
    specs: [
      { k: "Year", v: String(sub?.year_registered ?? sub?.year ?? "—") },
      { k: "Mileage", v: km(sub?.mileage) },
      { k: "Transmission", v: sub?.transmission || "—" },
      { k: "Fuel", v: sub?.fuel_type || "—" },
      { k: "Colour", v: sub?.colour || "—" },
      { k: "Condition", v: cond || "—" },
      { k: "Service history", v: serviceLabel(sub) || "—" },
      { k: "Province", v: sub?.dealership_province || "—" },
    ],
    offer,
    openListings: (site: string) => { v.setLiveListingsBrand(site); v.setLiveListingsOpen(true); },
  };
}

export type VehicleScreen = ReturnType<typeof useVehicleScreen>;
