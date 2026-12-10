/** Submission workspace rebuilt to the supplied gallery/timeline/cover-comparison mockup. */
import React from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Clock from "lucide-react-native/icons/clock";
import Fuel from "lucide-react-native/icons/fuel";
import Palette from "lucide-react-native/icons/palette";
import Wrench from "lucide-react-native/icons/wrench";
import Check from "lucide-react-native/icons/check";
import Svg, { Path } from "react-native-svg";
import { DesktopValuation } from "../DesktopValuation";
import { km } from "../format";
import { TrustReportButton } from "../TrustReportButton";
import { useNow } from "../useNow";
import { BuyIn, OutcomeSheets } from "./parts";
import { Overlays } from "./Overlays";
import { ReportsTab, SiteButtons, VehicleRecon } from "./Tabs";
import { stripItems } from "./model";
import { DesktopGallery, DesktopTimeline } from "./DesktopGallery";
import { DesktopCoverTable, DesktopOutcome } from "./DesktopCovers";
import { ScrollRegion } from "../ScrollRegion";
import { feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

const displayedSpecs = new Set(["Transmission", "Fuel", "Colour", "Service history", "Mileage"]);

function VehicleFacts({ x }: { x: VehicleScreen }) {
  const spec = (key: string) => x.specs.find(s => s.k === key)?.v || "—";
  const service = spec("Service history");
  const details = stripItems(x.specs, x.sub).filter(sp => !displayedSpecs.has(sp.k));
  const valuationNote = [!x.tu.estimate && x.tu.note, x.tu.previous].filter(Boolean).join(" · ");
  return <View style={[ds.panel, ds.facts]} testID="vehicle-facts">
    <Text accessibilityRole="header" style={ds.heading}>Vehicle details</Text>
    <View style={ds.quickFacts}>
      <View style={[ds.row, { gap: 10 }]}><Svg width={19} height={19} viewBox="0 0 24 24" aria-hidden><Path d="M5 3v18M12 3v18M19 3v18M5 9h14M5 15h14" stroke={D.text} strokeWidth={1.4} fill="none" /></Svg><Text style={[ds.text, { fontSize: 12 }]}>{spec("Transmission")}</Text></View>
      <View style={[ds.row, { gap: 10 }]}><Fuel size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>{spec("Fuel")}</Text></View>
      <View style={[ds.row, { gap: 10 }]}><Palette size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>{spec("Colour")}</Text></View>
      <View style={[ds.row, { gap: 10 }]} accessibilityLabel={`Service history: ${service}`}><Wrench size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>Service history</Text>{service.startsWith("Full") ? <Check size={16} color={D.green} /> : <Text style={ds.small}>{service}</Text>}</View>
    </View>
    <DesktopValuation trade={x.tu.trade} retail={x.tu.retail} estimate={x.tu.estimate} answered={x.tu.answered} />
    {valuationNote ? <Text style={ds.small} testID="spec-tu-latest">{valuationNote}</Text> : null}
    <View style={ds.additionalFacts} testID="vehicle-additional-details">
      <View style={ds.specs}>
        {details.map(sp => <View key={sp.k}><Text style={ds.small}>{sp.k}</Text><Text style={ds.text}>{sp.v}</Text></View>)}
      </View>
      <BuyIn x={x} inline />
    </View>
  </View>;
}

function DetailPanel({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <View style={[ds.panel, ds.detailPanel]} testID={id}>
      <Text accessibilityRole="header" style={ds.heading}>{title}</Text>
      {children}
    </View>
  );
}

function DetailPanels({ x }: { x: VehicleScreen }) {
  const reports = x.reportRows.filter(report => report.key !== "pdf");
  return (
    <View style={ds.detailRow}>
      <DetailPanel title="Live market listings" id="vehicle-market">
        <SiteButtons compact sites={x.market} onOpen={site => x.openListings(site.site)} />
      </DetailPanel>
      <DetailPanel title="Condition & recon" id="vehicle-recon">
        <VehicleRecon x={x} compact />
      </DetailPanel>
      <DetailPanel title="VIN reports" id="vehicle-reports">
        {reports.length ? <ReportsTab compact rows={reports} /> : <Text style={ds.small}>No VIN reports available for this vehicle.</Text>}
      </DetailPanel>
    </View>
  );
}

export function VehicleDesktop({ s: x }: { s: VehicleScreen }) {
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const stacked = width < 1440;
  const narrowHeader = width < 1200;
  const stage = x.stage === "decide" ? "Ready to sell" : x.stageLabel;
  return <>
    <View style={[ds.page, ds.content]} testID="vehicle-detail-desktop">
      <View style={ds.headerBlock} testID="vehicle-header">
        <Pressable onPress={() => router.push("/(app)/submissions" as never)} accessibilityRole="link" testID="back" style={ds.back}><ArrowLeft size={16} color={D.text} /><Text style={[ds.text, { fontSize: 13 }]}>Back to Submissions</Text></Pressable>
        <View style={[ds.header, narrowHeader && ds.headerStack]}>
          <View style={[ds.identity, narrowHeader && ds.identityStack]}>
            <Text accessibilityRole="header" style={ds.title}>{x.title}</Text>
            <View style={ds.meta}>
              <Text style={ds.headerMeta}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null].filter(Boolean).join(" · ")}</Text>
              <View style={ds.pills}>
                <View style={[ds.badge, x.stage !== "decide" && x.stage !== "done" && ds.badgeDim]}><Text style={[ds.badgeText, x.stage !== "decide" && x.stage !== "done" && ds.badgeTextDim]}>{stage}</Text></View>
                {!x.committed ? <View style={ds.feed}><Clock size={13} color={D.amber} /><Text style={ds.feedText}>{feedCountdown(x.sub?.feed_until, now)}</Text></View> : null}
              </View>
            </View>
          </View>
          <View style={ds.headerReport}>
            <TrustReportButton onPress={x.v.handleDownloadPdf} pending={!!x.v.downloadingPdf} testID="download-pdf" />
          </View>
          {narrowHeader ? null : <View style={ds.headerBalance} aria-hidden />}
        </View>
      </View>
      <ScrollRegion style={ds.tableFill} contentContainerStyle={{ gap: 12 }} testID="vehicle-detail-scroll">
        <View style={[ds.columns, stacked && ds.columnsStack]}>
          <View style={[ds.left, !stacked && ds.leftWide]}>
            <View style={ds.mediaRow}><DesktopGallery key={x.sub?.id} sub={x.sub} /><DesktopTimeline sub={x.sub} now={now} /></View>
            {!stacked ? <VehicleFacts x={x} /> : null}
          </View>
          <View style={stacked ? ds.right : ds.rightWide}>
            <View style={[ds.right, !stacked && ds.coverColumnWide]}>
              <DesktopOutcome x={x} />
              <DesktopCoverTable x={x} fill={!stacked} />
            </View>
          </View>
        </View>
        {stacked ? <VehicleFacts x={x} /> : null}
        <DetailPanels x={x} />
      </ScrollRegion>
    </View>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} /><Overlays v={x.v} />
  </>;
}
