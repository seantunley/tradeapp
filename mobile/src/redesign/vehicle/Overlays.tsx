/** The existing pop-ups the vehicle screen opens: live listings, the photo viewer and the report dialogs. */
import React from "react";

import PhotoCarousel from "@/src/components/PhotoCarousel";
import LiveListingsModal from "@/src/components/vehicle/modals/LiveListingsModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";

export function Overlays({ v }: { v: any }) {
  const sub = v.sub;
  return (
    <>
      <LiveListingsModal
        visible={v.liveListingsOpen}
        brand={v.liveListingsBrand}
        onBrandChange={v.setLiveListingsBrand}
        onClose={() => v.setLiveListingsOpen(false)}
        colors={v.colors}
        make={sub.make_name}
        model={sub.model_name}
        derivative={sub.derivative_name}
        fuelType={sub.fuel_type}
        transmission={sub.transmission}
        year={sub.year_of_production ?? sub.year}
        yearFrom={sub.variant_manufacture_range?.min ?? null}
        yearTo={sub.variant_manufacture_range?.max ?? null}
        submissionId={sub.id}
      />
      <PhotoCarousel photos={v.carouselPhotos} initialIndex={v.carouselIdx ?? 0} visible={v.carouselIdx !== null} onClose={() => v.setCarouselIdx(null)} />
      <ConfirmReportModal
        visible={v.confirmReport !== null}
        report={v.confirmReport}
        vin={sub?.vin}
        ordering={!!v.orderingReportType}
        onCancel={() => v.setConfirmReport(null)}
        onConfirm={v.submitReportOrder}
        colors={v.colors}
        styles={v.styles}
      />
      <ViewReportModal report={v.viewingReport} onClose={() => v.setViewingReport(null)} onOpenPdf={v.handleOpenReportPdf} colors={v.colors} styles={v.styles} />
    </>
  );
}
