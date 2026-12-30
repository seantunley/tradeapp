import { useState } from "react";
import { Image, Text, View } from "react-native";
import { C } from "@/src/redesign/tokens";
import { useCockpitColors } from "@/src/theme/cockpit";
import { AdminText } from "@/src/features/admin-shell/AdminText";
import { Button } from "@/src/features/admin-shell/ui";

export const placements = {
  recon_footer: {
    name: "Recon suppliers", position: "After the supplier list, separate from saved contacts.",
    brand: "Wheelhouse", headline: "Alloy wheel repairs at your dealership",
    detail: "Book a mobile team for a full day of wheel repairs.", action: "Get a quote",
    context: "Panel repairs", meta: "Bodywork",
  },
  history_footer: {
    name: "Valuation History", position: "After the page controls, clear of prices and outcomes.",
    brand: "Motorway Logistics", headline: "Moving stock between branches?",
    detail: "Arrange door-to-door vehicle transport nationwide.", action: "Learn more",
    context: "Valuation History", meta: "End of page",
  },
  reports_footer: {
    name: "Reports", position: "Below saved reports, outside orders and report details.",
    brand: "Workshop One", headline: "Get stock ready for the showroom",
    detail: "Explore detailing packages for trade vehicles.", action: "View offer",
    context: "Saved reports", meta: "End of list",
  },
} as const;

export type Placement = keyof typeof placements;
export const keys = Object.keys(placements) as Placement[];
export type Creative = { advertiser: string; headline: string; detail: string; action: string };
export function sample(key: Placement): Creative {
  const { brand, headline, detail, action } = placements[key];
  return { advertiser: brand, headline, detail, action };
}

// A static, non-interactive mock of the end of a page. No dealer records, links or telemetry.
export function PlacementPreview({ placement, creative, image }: {
  placement: Placement; creative: Creative; image?: string | null;
}) {
  const c = useCockpitColors();
  const [phone, setPhone] = useState(false);
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const compact = phone || width < 470;
  const where = placements[placement];
  const initials = creative.advertiser.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const action = creative.action ? <Text style={{ fontSize: 13, fontWeight: "600", color: C.green }}>
    {creative.action} ↗
  </Text> : null;
  return <View style={{ gap: 12 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <AdminText style={{ flexGrow: 1, fontWeight: "600", color: c.text }}>Placement preview</AdminText>
      {width >= 470 && <Button size="small" label={phone ? "Show desktop" : "Show phone"} onPress={() => setPhone(!phone)} />}
    </View>
    <View style={{ width: phone && width >= 470 ? 358 : "100%", padding: 14, gap: 14, borderRadius: 14, backgroundColor: C.ink }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Text style={{ color: C.paper, flex: 1, fontSize: 14, fontWeight: "600" }}>{where.context}</Text>
        <Text style={{ color: C.sand, fontSize: 12 }}>{where.meta}</Text>
      </View>
      <View testID="sponsored-preview" style={{ backgroundColor: C.slate, borderColor: C.mist, borderWidth: 1,
        padding: 12, gap: 12, borderRadius: 12, flexDirection: "row", alignItems: "center" }}>
        {image && failed !== image
          ? <Image source={{ uri: image }} accessible={false} resizeMode="cover" onError={() => setFailed(image)}
              style={{ width: compact ? 60 : 104, height: compact ? 50 : 65, borderRadius: 8 }} />
          : <View style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: C.amberTint, justifyContent: "center", alignItems: "center" }}>
              <Text style={{ fontSize: 16, fontWeight: "700", color: C.amber }}>{initials || "•"}</Text>
            </View>}
        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <Text style={{ color: C.amber, fontWeight: "600", fontSize: 12 }}>Sponsored</Text>
            <Text style={{ color: C.sand, fontSize: 12, flexShrink: 1 }}>{creative.advertiser || "Advertiser"}</Text>
          </View>
          <Text style={{ fontWeight: "600", fontSize: 15, lineHeight: 20, color: C.paper }}>{creative.headline || "Your headline"}</Text>
          {!!creative.detail && <Text style={{ color: C.sand, fontSize: 13, lineHeight: 18 }}>{creative.detail}</Text>}
          {compact && action}
        </View>
        {!compact && action}
      </View>
    </View>
    {image && failed === image && <AdminText style={{ color: c.warn }}>Image unavailable. Showing initials.</AdminText>}
    <AdminText style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19 }}>{where.position} One static card. Links are disabled.</AdminText>
  </View>;
}
