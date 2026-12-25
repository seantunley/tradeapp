/** The dialogs the owner's car page opens (#621): photos, live listings and the VIN report dialogs, in the Car Feed
 *  design (Sheets.tsx), driven by the vehicle screen's existing state and handlers. */
import React from "react";

import { photoList } from "./DesktopGallery";
import { titleOf } from "./model";
import { ListingsSheet, OrderReportSheet, PhotosSheet, ReportSheet } from "./Sheets";

export function Overlays({ v }: { v: any }) {
  const sub = v.sub;
  const title = titleOf(sub);
  return (
    <>
      <ListingsSheet open={!!v.liveListingsOpen} site={v.liveListingsBrand} onSite={v.setLiveListingsBrand}
        onClose={() => v.setLiveListingsOpen(false)} sub={sub}
        placed={v.isOwningDealer ? { title, mileage: sub?.mileage ?? null, photo: photoList(sub)[0], own: true } : null} />
      <PhotosSheet open={v.carouselIdx !== null} title={title} photos={v.carouselPhotos ?? []} onClose={() => v.setCarouselIdx(null)} />
      <OrderReportSheet report={v.confirmReport} vin={sub?.vin} ordering={!!v.orderingReportType}
        onCancel={() => v.setConfirmReport(null)} onConfirm={v.submitReportOrder} />
      <ReportSheet report={v.viewingReport} car={title} vin={sub?.vin} onClose={() => v.setViewingReport(null)} onOpenPdf={v.handleOpenReportPdf} />
    </>
  );
}
