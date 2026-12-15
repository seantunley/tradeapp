import { useState } from "react";
import { ScrollView, View } from "react-native";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import { toast } from "@/src/components/feedback/toast";
import { adminVehicleRequests } from "@/src/features/admin-dashboard/hooks/adminVehicleRequests";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { Tabs, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { CarHeader } from "./CarHeader";
import { CompareCard } from "./CompareCard";
import { CoversTab } from "./CoversTab";
import { DocumentsTab } from "./DocumentsTab";
import { HistoryTab, readAudit } from "./HistoryTab";
import { PhotosTab, mainPhotos, otherPhotos } from "./PhotosTab";
import { ReportsTab } from "./ReportsTab";
import { SummaryTab } from "./SummaryTab";
import { ValuesPanel } from "./ValuesPanel";
import { VehicleTab } from "./VehicleTab";
import { readRecords, reportRows, type AuditEntry, type Car, type CarRecords, type CoverBook } from "./model";
import { useLazyRead } from "./useLazyRead";

type Tab = "summary" | "vehicle" | "photos" | "reports" | "covers" | "documents" | "history";
type Picked = { id?: string; tab: Tab; seen: Partial<Record<Tab, true>> };

const readPanelPhotos = (raw: any): Record<string, string> => (raw?.panel_photos && typeof raw.panel_photos === "object" ? raw.panel_photos : {});

/**
 * The car page (#1126): header, seven tabs, and the values panel beside them (kept in view while the page scrolls;
 * above the tabs when there is no room). One detail read opens it; Photos, Documents and History read their own data
 * the first time their tab opens, and nothing polls.
 */
export function CarPage({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { selected, isWideGrid, coverBook, vinMatches, vinCompareOpen, setVinCompareOpen } = screen;
  const now = useNow();
  // The tab belongs to one car: opening another starts on Summary again, and its heavy tabs unread.
  const [picked, setPicked] = useState<Picked>({ tab: "summary", seen: {} });
  const cur: Picked = picked.id === selected?.id ? picked : { id: selected?.id, tab: "summary", seen: {} };
  const go = (tab: Tab) => setPicked({ id: selected?.id, tab, seen: { ...cur.seen, [tab]: true } });
  const [areaWidth, setAreaWidth] = useState(0);
  const [slide, setSlide] = useState<number | null>(null);
  const id = selected?.id ?? null;
  const car = (selected ?? {}) as Car;
  // The records are read when Documents opens or the TransUnion card's Lookups is first pressed: one read for both.
  const [lookupsFor, setLookupsFor] = useState<string | null>(null);
  const records = useLazyRead<CarRecords>(id ? `/api/admin/submissions/${id}/records` : null, !!cur.seen.documents || (!!id && lookupsFor === id), readRecords);
  const audit = useLazyRead<AuditEntry[]>(id ? `/api/admin/audit?collection=submissions&entity_id=${encodeURIComponent(id)}&limit=100` : null, !!cur.seen.history, readAudit);
  const panelPhotos = useLazyRead<Record<string, string>>(id && car.panel_photo_ids?.length ? `/api/submissions/${id}/panel-photos` : null, !!cur.seen.photos, readPanelPhotos);
  if (!selected) return null;

  const sideBySide = isWideGrid && areaWidth >= 940;
  const covers = coverBook as CoverBook;
  const photoTiles = [...mainPhotos(car), ...otherPhotos(car, panelPhotos.value)];
  const coverCount = covers.status === "ready" ? covers.counts?.all ?? covers.rows.length : undefined;
  const open = (uri: string) => setSlide(Math.max(0, photoTiles.findIndex((t) => t.uri === uri)));
  const body = (
    <View style={{ gap: 16 }}>
      <Tabs
        label="Car details"
        value={cur.tab}
        onChange={go}
        options={[
          { value: "summary", label: "Summary", testID: "admin-detail-tab-summary" },
          { value: "vehicle", label: "Vehicle", testID: "admin-detail-tab-vehicle" },
          { value: "photos", label: "Photos", count: photoTiles.length, testID: "admin-detail-tab-photos" },
          { value: "reports", label: "Reports", count: reportRows(car).length, testID: "admin-detail-tab-reports" },
          { value: "covers", label: "Covers", count: coverCount, testID: "admin-detail-tab-covers" },
          { value: "documents", label: "Documents", testID: "admin-detail-tab-documents" },
          { value: "history", label: "History", testID: "admin-detail-tab-history" },
        ]}
      />
      {cur.tab === "summary" ? <SummaryTab car={car} covers={covers} now={now} onReports={() => go("reports")} /> : null}
      {cur.tab === "vehicle" ? <VehicleTab car={car} /> : null}
      {cur.tab === "photos" ? <PhotosTab car={car} panels={panelPhotos} open={open} /> : null}
      {cur.tab === "reports" ? <ReportsTab screen={screen} /> : null}
      {cur.tab === "covers" ? <CoversTab car={car} book={covers} /> : null}
      {cur.tab === "documents" ? <DocumentsTab carId={selected.id} records={records} /> : null}
      {cur.tab === "history" ? <HistoryTab carId={selected.id} audit={audit} /> : null}
    </View>
  );
  // After "Look up again": the car's TransUnion fields at once, then the car read again (a free read, never another
  // lookup), so what the server works out from them, such as the estimate dealers see (`value_estimate`, set or
  // cleared), is current too. setSelected ignores an answer once another car is open. The lookups and history are
  // read again if their tabs were opened.
  const lookedUp = (patch: Car) => {
    const set = screen.setSelected;
    set({ ...selected, ...patch });
    adminVehicleRequests(selected.id).record()
      .then((fresh) => { if (fresh) set(fresh); })
      .catch((e) => toast.error("Couldn't refresh this car", e));
    records.reload();
    audit.reload();
  };
  const rail = (
    <ValuesPanel car={car} records={records} onWantRecords={() => setLookupsFor(selected.id)} onHistory={() => go("history")} onLookedUp={lookedUp} />
  );
  const railWidth = areaWidth <= 1056 ? 300 : 360;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 32, paddingBottom: 64 }}>
      <View style={{ width: "100%" }} onLayout={(e) => setAreaWidth(e.nativeEvent.layout.width)}>
        <CarHeader screen={screen} now={now} />
        {vinCompareOpen && vinMatches.length ? (
          <View style={{ marginTop: 20 }}>
            <CompareCard key={selected.id} car={car} matches={vinMatches as Car[]} onClose={() => setVinCompareOpen(false)} />
          </View>
        ) : sideBySide ? (
          <View style={{ flexDirection: "row", gap: railWidth === 300 ? 20 : 24, alignItems: "flex-start", marginTop: 20 }}>
            <View style={{ flex: 1, minWidth: 0 }}>{body}</View>
            <View style={[{ width: railWidth }, { position: "sticky", top: 20 } as object]}>{rail}</View>
          </View>
        ) : (
          <View style={{ gap: 20, marginTop: 20 }}>
            {rail}
            {body}
          </View>
        )}
      </View>
      <PhotoCarousel
        photos={photoTiles.map((t) => ({ uri: t.uri, label: t.label }))}
        initialIndex={slide ?? 0}
        visible={slide !== null}
        onClose={() => setSlide(null)}
      />
    </ScrollView>
  );
}
