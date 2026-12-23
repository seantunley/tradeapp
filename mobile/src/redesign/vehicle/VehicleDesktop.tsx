/** Receiving dealer workspace. The customer offer and market references remain independent of dealer covers. */
import React from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Clock from "lucide-react-native/icons/clock";
import Fuel from "lucide-react-native/icons/fuel";
import Palette from "lucide-react-native/icons/palette";
import Wrench from "lucide-react-native/icons/wrench";
import { DealLogRow } from "./DealLog";
import { ShareButton } from "./ShareCar";
import { feedUntil } from "../carStatus";
import Svg, { Path } from "react-native-svg";
import { InfoTip } from "../InfoTip";
import { valueTip } from "../keyTerms";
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
import { serviceLabel, stripItems } from "./model";
import { mono } from "../fonts";
import { TransUnionLogo } from "../TransUnionLogo";
import { DesktopGallery, DesktopTimeline } from "./DesktopGallery";
import { DesktopCoverTable } from "./DesktopCovers";
import { ScrollRegion } from "../ScrollRegion";
import { feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

const displayedSpecs = new Set(["Transmission", "Fuel", "Colour", "Service history", "Mileage"]);

/** Service history tone: full is green, partial amber, none red; not recorded stays neutral. */
function serviceTone(raw: unknown) {
  const v = String(raw ?? "");
  return v.startsWith("Full") ? D.green : v.startsWith("Partial") ? D.amber : v.startsWith("No") ? D.red : D.muted;
}

/** The middle block (owner, 15 Dec 2026, #1101): service history, identifiers, the timeline and the deal log, all open. */
function DetailsBlock({ x, now }: { x: VehicleScreen; now: number }) {
  const details = stripItems(x.specs, x.sub).filter(sp => !displayedSpecs.has(sp.k));
  const service = serviceLabel(x.sub);
  const tone = serviceTone(x.sub?.service_history);
  return <View style={[ds.panel, ds.middle]} testID="vehicle-details-block">
    <View style={[ds.service, { borderColor: tone + "73", backgroundColor: tone + "1A" }]} testID="service-history">
      <Wrench size={26} color={tone} aria-hidden />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[ds.eyebrow, { color: tone }]}>Service history</Text>
        <Text style={ds.serviceValue}>{service ?? "Not recorded"}</Text>
      </View>
    </View>
    <View style={ds.block}>
      <Text accessibilityRole="header" style={ds.eyebrow}>Identifiers</Text>
      <View style={ds.identifiers} testID="vehicle-additional-details">
        {details.map(sp => <View key={sp.k} style={[ds.identifier, sp.k === "VIN" && ds.identifierWide]}>
          <Text style={ds.identifierLabel}>{sp.k}</Text>
          <Text selectable style={[ds.text, sp.mono && mono, sp.mono && { fontSize: 15 }]}>{sp.v}</Text>
        </View>)}
      </View>
    </View>
    <View style={ds.block}><DesktopTimeline bare sub={x.sub} now={now} headingStyle={ds.eyebrow} /></View>
    <DealLogRow sub={x.sub} />
  </View>;
}

function VehicleFacts({ x }: { x: VehicleScreen }) {
  const spec = (key: string) => x.specs.find(s => s.k === key)?.v || "—";
  return <View style={ds.facts} testID="vehicle-facts">
    <Text accessibilityRole="header" style={ds.factsHeading}>Vehicle details</Text>
    <View style={ds.quickFacts}>
      <View style={ds.spec}><Svg width={17} height={17} viewBox="0 0 24 24" aria-hidden><Path d="M5 3v18M12 3v18M19 3v18M5 9h14M5 15h14" stroke={D.text} strokeWidth={1.4} fill="none" /></Svg><Text style={ds.fact}>{spec("Transmission")}</Text></View>
      <View style={ds.spec}><Fuel size={17} color={D.text} /><Text style={ds.fact}>{spec("Fuel")}</Text></View>
      <View style={ds.spec}><Palette size={17} color={D.text} /><Text style={ds.fact}>{spec("Colour")}</Text></View>
    </View>
    <MyOffer x={x} inline />
  </View>;
}

/** Trade and retail in their own block directly above Covers received (owner, 23 Dec 2026; was under My offer). */
function Valuation({ x }: { x: VehicleScreen }) {
  const valuationNote = [!x.tu.estimate && x.tu.note, x.tu.previous].filter(Boolean).join(" · ");
  return <View style={[ds.panel, ds.valuation]} testID="vehicle-valuation">
    <View style={ds.references} testID="desktop-valuation">
      {x.tu.trade == null && x.tu.retail == null ? <Text style={ds.text}>Reference figures unavailable</Text> :
        (["trade", "retail"] as const).map(key => (
          <View key={key} style={[ds.value, key === "retail" && ds.retail]} testID={`valuation-${key}`}>
            <View style={ds.referenceLabel} testID={key === "trade" && x.tu.estimate ? "spec-estimate" : undefined}>
              <Text style={ds.fact}>{valueLabel(key, x.tu.estimate)}</Text>
              {/* `start`: centred, trade's ran past the left edge (#726). `below`: this
                  block can be the first in the scroll area, which cuts off a tooltip that opens upwards. */}
              {key === "trade" && x.tu.estimate ? <InfoTip label="About this estimate" text={estimateLine(x.tu.answered)} testID="estimate-info" start below />
                : !x.tu.estimate ? <InfoTip {...valueTip(key)} start below /> : null}
            </View>
            <Text style={ds.valueAmount}>{rand(x.tu[key])}</Text>
          </View>
        ))}
      {/* TransUnion's one-colour logo beside its figures (owner, 15 Dec 2026, #1101). The slot keeps its width when the values
          are an estimate, which is not TransUnion's, so the figures never shift. */}
      {x.tu.trade == null && x.tu.retail == null ? null : <View style={ds.sourceLogo} testID="valuation-source-logo">
        {x.tu.estimate ? null : <TransUnionLogo height={20} color={D.text} />}
      </View>}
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
      <DetailPanel title="Reports" id="vehicle-reports">
        {reports.length ? <ReportsTab compact rows={reports} /> : <Text style={ds.small}>No reports available for this vehicle.</Text>}
      </DetailPanel>
    </View>
  );
}

export function VehicleDesktop({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const stacked = width < 1180;
  const medium = !stacked && width < 1400; // a narrower window gives the covers table room before the photos
  const live = !x.committed && !x.needsCheck && x.sub.can_place_cover !== false &&
    (x.sub.can_place_cover === true || x.sub.status === "priced") && (feedUntil(x.sub) ?? 0) > now;
  const feed = feedCountdown(x.sub?.feed_until, now).replace(" left open for covers", " left");
  const covers = <><Valuation x={x} /><DesktopCoverTable key={x.sub.id} x={x} now={now} /></>;
  return <>
    <View style={[ds.page, ds.content]} testID="vehicle-detail-desktop">
      <VehicleDetailHeader modelInTitle testID="vehicle-header" year={x.sub?.year_registered ?? x.sub?.year}
        make={x.sub?.make_name} model={x.sub?.model_name} derivative={x.sub?.derivative_name}
        back={<Pressable onPress={backToDesk ?? (() => router.push("/(app)/submissions" as never))} accessibilityRole="link" testID="back" {...FOCUS_ROOM} style={ds.back}><ArrowLeft size={16} color={D.text} /><Text style={[ds.text, { fontSize: 13 }]}>{backToDesk ? "Back to Trading desk" : "Back to My Valuations"}</Text></Pressable>}
        report={null}
        actions={<View style={ds.headerActions}>
          {live ? <ShareButton sub={x.sub} /> : null}
          <TrustReportButton simple preview waiting={x.historyArriving} onPress={x.openTrustReport} testID="download-pdf" />
        </View>}>
        <View style={ds.meta}>
          <Text style={ds.headerMeta}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null].filter(Boolean).join(" · ")}</Text>
          <View style={ds.pills}>
            {live ? <Tag label="Open for covers" tone="green" testID="vehicle-status" /> : <Tag {...x.statusBadge} testID="vehicle-status" />}
            {x.needsCheck ? <SubmissionAttention /> : null}
            {!x.committed && (live || feed === "Covers closed") ? <View style={ds.feed}><Clock size={13} color={D.amber} /><Text style={ds.feedText}>{feed}</Text></View> : null}
          </View>
        </View>
      </VehicleDetailHeader>
      <ScrollRegion style={ds.tableFill} contentContainerStyle={{ gap: 12 }} testID="vehicle-detail-scroll">
        <View style={[ds.columns, stacked && ds.columnsStack]}>
          {stacked ? covers : null}
          <View key={`vehicle-${x.sub.id}`} style={[ds.panel, ds.left, !stacked && ds.leftWide, medium && ds.leftMedium]}>
            <DesktopGallery sub={x.sub} />
            <VehicleFacts x={x} />
          </View>
          <View style={!stacked ? ds.middleWide : null}><DetailsBlock x={x} now={now} /></View>
          {!stacked ? <View style={[ds.coversWide, medium && ds.coversMedium]}>{covers}</View> : null}
        </View>
        <DetailPanels x={x} />
      </ScrollRegion>
    </View>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} /><Overlays v={x.v} />
  </>;
}
