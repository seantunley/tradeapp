/** Receiving dealer workspace. The customer offer and market references remain independent of dealer covers. */
import React, { useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Clock from "lucide-react-native/icons/clock";
import Fuel from "lucide-react-native/icons/fuel";
import Palette from "lucide-react-native/icons/palette";
import Wrench from "lucide-react-native/icons/wrench";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { DealLogButton } from "./DealLog";
import { ShareButton } from "./ShareCar";
import { feedUntil } from "../carStatus";
import { Sheet } from "../Sheet";
import Svg, { Path } from "react-native-svg";
import { InfoTip } from "../InfoTip";
import { valueLabel, estimateLine } from "@/src/features/vehicle/tuAnswer";
import { km, rand } from "../format";
import { SubmissionAttention } from "../SubmissionAttention";
import { TrustReportButton } from "../TrustReportButton";
import { VehicleDetailHeader } from "../VehicleDetailHeader";
import { useNow } from "../useNow";
import { FOCUS_ROOM, Tag } from "../ui";
import { MyOffer, OutcomeSheets } from "./parts";
import { Overlays } from "./Overlays";
import { ReportsTab, SiteButtons, VehicleRecon } from "./Tabs";
import { stripItems } from "./model";
import { DesktopGallery, DesktopTimeline } from "./DesktopGallery";
import { DesktopCoverTable } from "./DesktopCovers";
import { ScrollRegion } from "../ScrollRegion";
import { feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

const displayedSpecs = new Set(["Transmission", "Fuel", "Colour", "Service history", "Mileage"]);

function VehicleFacts({ x, now }: { x: VehicleScreen; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const spec = (key: string) => x.specs.find(s => s.k === key)?.v || "—";
  const details = stripItems(x.specs, x.sub).filter(sp => !displayedSpecs.has(sp.k));
  const valuationNote = [!x.tu.estimate && x.tu.note, x.tu.previous].filter(Boolean).join(" · ");
  return <View style={ds.facts} testID="vehicle-facts">
    <Text accessibilityRole="header" style={ds.factsHeading}>Vehicle details</Text>
    <View style={ds.quickFacts}>
      <View style={ds.spec}><Svg width={17} height={17} viewBox="0 0 24 24" aria-hidden><Path d="M5 3v18M12 3v18M19 3v18M5 9h14M5 15h14" stroke={D.text} strokeWidth={1.4} fill="none" /></Svg><Text style={ds.fact}>{spec("Transmission")}</Text></View>
      <View style={ds.spec}><Fuel size={17} color={D.text} /><Text style={ds.fact}>{spec("Fuel")}</Text></View>
      <View style={ds.spec}><Palette size={17} color={D.text} /><Text style={ds.fact}>{spec("Colour")}</Text></View>
      <View style={ds.spec}><Wrench size={17} color={D.text} /><Text style={ds.fact}>{spec("Service history") === "—" ? "Service history —" : spec("Service history")}</Text></View>
      <Pressable onPress={() => setExpanded(true)} accessibilityRole="button" testID="show-identifiers" {...FOCUS_ROOM} style={ds.spec}>
        <Text style={[ds.fact, { color: D.green }]}>View identifiers</Text><ChevronDown size={17} color={D.green} />
      </Pressable>
    </View>
    <Sheet open={expanded} onClose={() => setExpanded(false)} title="Vehicle details" width={540} testID="identifiers-sheet">
      <View style={ds.specs} testID="vehicle-additional-details">
        {details.map(sp => <View key={sp.k}><Text style={ds.small}>{sp.k}</Text><Text selectable style={ds.text}>{sp.v}</Text></View>)}
      </View>
      <DesktopTimeline sub={x.sub} now={now} />
    </Sheet>
    <MyOffer x={x} inline />
    <View style={ds.references} testID="desktop-valuation">
      {x.tu.trade == null && x.tu.retail == null ? <Text style={ds.text}>Reference figures unavailable</Text> :
        (["trade", "retail"] as const).map(key => (
          <View key={key} style={[ds.value, key === "retail" && ds.retail]} testID={`valuation-${key}`}>
            <View style={ds.referenceLabel} testID={key === "trade" && x.tu.estimate ? "spec-estimate" : undefined}>
              <Text style={ds.fact}>{valueLabel(key, x.tu.estimate)}</Text>
              {key === "trade" ? <InfoTip label={x.tu.estimate ? "About this estimate" : "Reference source"}
                text={x.tu.estimate ? estimateLine(x.tu.answered) : "Reference figures supplied by TransUnion."}
                testID={x.tu.estimate ? "estimate-info" : "trade-info"} /> : null}
            </View>
            <Text style={ds.valueAmount}>{rand(x.tu[key])}</Text>
          </View>
        ))}
    </View>
    {valuationNote ? <Text style={ds.small} testID="spec-tu-latest">{valuationNote}</Text> : null}
  </View>;
}

function DetailPanel({ title, id, children }: { title?: string; id: string; children: React.ReactNode }) {
  return (
    <View style={[ds.panel, ds.detailPanel]} testID={id}>
      {title ? <Text accessibilityRole="header" style={ds.heading}>{title}</Text> : null}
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
      <DetailPanel id="vehicle-recon">
        <VehicleRecon x={x} compact heading={<Text accessibilityRole="header" style={ds.heading}>Condition & recon</Text>} />
      </DetailPanel>
      <DetailPanel title="VIN reports" id="vehicle-reports">
        {reports.length ? <ReportsTab compact rows={reports} /> : <Text style={ds.small}>No VIN reports available for this vehicle.</Text>}
      </DetailPanel>
    </View>
  );
}

export function VehicleDesktop({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const stacked = width < 1180;
  const live = !x.committed && !x.needsCheck && x.sub.can_place_cover !== false &&
    (x.sub.can_place_cover === true || x.sub.status === "priced") && (feedUntil(x.sub) ?? 0) > now;
  const feed = feedCountdown(x.sub?.feed_until, now).replace(" left in feed", " left");
  const covers = <DesktopCoverTable key={x.sub.id} x={x} now={now} />;
  return <>
    <View style={[ds.page, ds.content]} testID="vehicle-detail-desktop">
      <VehicleDetailHeader modelInTitle testID="vehicle-header" year={x.sub?.year_registered ?? x.sub?.year}
        make={x.sub?.make_name} model={x.sub?.model_name} derivative={x.sub?.derivative_name}
        back={<Pressable onPress={backToDesk ?? (() => router.push("/(app)/submissions" as never))} accessibilityRole="link" testID="back" {...FOCUS_ROOM} style={ds.back}><ArrowLeft size={16} color={D.text} /><Text style={[ds.text, { fontSize: 13 }]}>{backToDesk ? "Back to Trading desk" : "Back to My Valuations"}</Text></Pressable>}
        report={null}
        actions={<View style={ds.headerActions}>
          {live ? <ShareButton sub={x.sub} /> : null}
          <TrustReportButton simple preview waiting={x.historyArriving} onPress={x.openTrustReport} testID="download-pdf" />
          <DealLogButton sub={x.sub} />
        </View>}>
        <View style={ds.meta}>
          <Text style={ds.headerMeta}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null].filter(Boolean).join(" · ")}</Text>
          <View style={ds.pills}>
            {live ? <Tag label="Open for covers" tone="green" testID="vehicle-status" /> : <Tag {...x.statusBadge} testID="vehicle-status" />}
            {x.needsCheck ? <SubmissionAttention /> : null}
            {!x.committed && (live || feed === "Feed ended") ? <View style={ds.feed}><Clock size={13} color={D.amber} /><Text style={ds.feedText}>{feed}</Text></View> : null}
          </View>
        </View>
      </VehicleDetailHeader>
      <ScrollRegion style={ds.tableFill} contentContainerStyle={{ gap: 12 }} testID="vehicle-detail-scroll">
        <View style={[ds.columns, stacked && ds.columnsStack]}>
          {stacked ? covers : null}
          <View key={`vehicle-${x.sub.id}`} style={[ds.panel, ds.left, !stacked && ds.leftWide]}>
            <DesktopGallery sub={x.sub} />
            <VehicleFacts x={x} now={now} />
          </View>
          {!stacked ? <View style={{ flex: 1, minWidth: 0 }}>{covers}</View> : null}
        </View>
        <DetailPanels x={x} />
      </ScrollRegion>
    </View>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} /><Overlays v={x.v} />
  </>;
}
