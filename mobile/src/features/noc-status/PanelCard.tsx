import React from "react";
import { Pressable, View } from "react-native";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleHelp from "lucide-react-native/icons/circle-help";
import CircleMinus from "lucide-react-native/icons/circle-minus";
import OctagonAlert from "lucide-react-native/icons/octagon-alert";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { useCockpitColors, type CockpitPalette } from "@/src/theme/cockpit";
import { WORD, type Panel, type Tone } from "./model";

const ICON = { red: OctagonAlert, amber: TriangleAlert, green: CircleCheck, unknown: CircleHelp, off: CircleMinus };

export function toneColor(c: CockpitPalette, tone: Tone): string {
  return { red: c.danger, amber: c.warn, green: c.ok, unknown: c.info, off: c.textSecondary }[tone];
}

export function ToneIcon({ tone, size, color }: { tone: Tone; size: number; color: string }) {
  const Icon = ICON[tone];
  return <Icon size={size} color={color} strokeWidth={2.1} />;
}

/**
 * One panel. `u` is the text unit, so the same card reads on a phone and across a room. `old`: the reading is too old to
 * trust, so its colour goes and it says "Last known". `most`: how many problems fit. `size`: a line on a phone, a card
 * on the board, or one of the board's two large cards for the worst panels.
 */
export function PanelCard({ panel, u, old, most, size, onOpen }: {
  panel: Panel; u: number; old: boolean; most: number; size: "row" | "card" | "lead"; onOpen?: () => void;
}) {
  const fill = size !== "row";
  const t = size === "lead" ? u * 1.25 : u; // the problems themselves are what the large cards enlarge
  const c = useCockpitColors();
  const color = old ? c.textSecondary : toneColor(c, panel.tone);
  const loud = !old && panel.tone === "red";
  const word = (old ? "Last known: " : "") + WORD[panel.tone];
  const shown = panel.problems.slice(0, most);
  const more = panel.problems.length - shown.length;
  const muted = { color: c.textSecondary, fontSize: t * 0.93, lineHeight: t * 1.35 };
  const small = { color: c.textSecondary, fontSize: u * 0.93, lineHeight: u * 1.35 };
  const said = [panel.name, word, ...(shown.length ? shown.map((p) => p.title) : [panel.headline])].join(". ");
  return (
    <Pressable testID={"noc-panel-" + panel.id} disabled={!onOpen} onPress={onOpen}
      accessibilityRole={onOpen ? "button" : undefined} accessibilityLabel={onOpen ? said + ". Open the panel" : undefined}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        { flex: fill ? 1 : undefined, minWidth: 0, borderRadius: 14, borderWidth: 1, borderColor: loud ? c.danger : c.border,
          backgroundColor: c.card, overflow: "hidden" },
        !!onOpen && (hovered || pressed) && { backgroundColor: c.cardElev },
      ]}>
      <View style={{ flex: fill ? 1 : undefined, padding: u * 1.2, gap: u * 0.9, backgroundColor: loud ? c.dangerBg : undefined }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: u * 0.7 }}>
          <ToneIcon tone={panel.tone} size={u * 1.6} color={color} />
          <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: u * 0.7 }}>
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: u * 1.35, lineHeight: u * 1.75, fontWeight: "700" }}>{panel.name}</Text>
            <Text testID={"noc-tone-" + panel.id} style={{ color, fontSize: u, lineHeight: u * 1.4, fontWeight: "700" }}>{word}</Text>
          </View>
          {onOpen ? <ChevronRight size={u * 1.3} color={c.textSecondary} /> : null}
        </View>
        {shown.length ? (
          <View style={{ gap: t * 0.6 }}>
            {shown.map((p) => (
              <View key={p.key} style={{ flexDirection: "row", gap: t * 0.6 }}>
                <View style={{ paddingTop: t * 0.2 }}>
                  <ToneIcon tone={p.tone} size={t} color={old ? c.textSecondary : toneColor(c, p.tone)} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: c.text, fontSize: t, lineHeight: t * 1.4, fontWeight: "600" }}>{p.title}</Text>
                  {p.detail ? <Text numberOfLines={2} style={muted}>{p.detail}</Text> : null}
                </View>
              </View>
            ))}
            {more ? <Text style={muted}>And {more} more</Text> : null}
          </View>
        ) : panel.tone !== "green" ? (
          <View>
            <Text style={{ color: c.text, fontSize: t, lineHeight: t * 1.4, fontWeight: "600" }}>{panel.headline}</Text>
            {panel.note ? <Text style={muted}>{panel.note}</Text> : null}
          </View>
        ) : null}
        {!panel.figures.length ? null : !fill ? (
          <Text style={small}>{panel.figures.map((f) => `${f.label}: ${f.value}`).join("  ·  ")}</Text>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: u * 2, rowGap: u * 0.6, marginTop: "auto" }}>
            {panel.figures.map((f) => (
              <View key={f.label}>
                <Text style={{ color: c.text, fontSize: u * 1.9, lineHeight: u * 2.3, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{f.value}</Text>
                <Text style={small}>{f.label}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </Pressable>
  );
}
