import React, { useContext, useState } from "react";
import { Pressable, Text, View } from "react-native";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import MousePointerClick from "lucide-react-native/icons/mouse-pointer-click";
import { Ionicons } from "@expo/vector-icons";
import { DesktopConsole, tint, useLayout, useOpsStyles, useTone, type IconName } from "../ui";
import type { Level } from "../model";

export const OpenSection = React.createContext<(view: string) => void>(() => {});
export type RegisterRow = {
  id: string;
  values: [string, string | number, string | number, string | number];
  accent?: number;
  level?: Level;
  note?: string;
  details?: React.ReactNode;
  testID?: string;
};
type Props = {
  title: string;
  period?: string;
  columns: [string, string, string, string];
  rows: RegisterRow[];
  panel: string;
  icon: IconName;
  guide?: string;
  link?: [string, string];
  empty?: string;
  initial?: string | null;
  tools?: React.ReactNode;
  selection?: [string | null, (key: string | null) => void];
  stale?: boolean;
};

const line = { flexDirection: "row", alignItems: "center", gap: 12 } as const;
const weights = [1.7, 1, .85, 1];

// Selection follows a stable record key as readings refresh or change order.
// Paging is local to the supplied window and never asks the server for more rows.
export function DesktopRegister(props: Props) {
  return useContext(DesktopConsole) ? <Register {...props}/> : null;
}

function Register({ title, period, columns, rows, panel, guide, link, icon, empty, initial, tools, selection, stale }: Props) {
  const { s, c } = useOpsStyles();
  const { width } = useLayout();
  const tone = useTone();
  const open = useContext(OpenSection);
  const localSelection = useState(initial ?? null);
  const [id, select] = selection ?? localSelection;
  const selected = rows.find(r => r.id === id) ?? rows[0];
  const [expanded, expand] = useState(false);
  const many = rows.length > 10;
  const all = expanded || !many || rows.indexOf(selected) >= 10;
  const visible = all ? rows : rows.slice(0,10);
  const inset = width < 1220 ? 14 : 21;
  const row = { ...line, gap: width < 1220 ? 7 : 12, paddingHorizontal: inset, borderTopWidth: 1, borderColor: c.border };
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
    <View nativeID="ops-register" style={[s.card, { flex: width < 1220 ? 1.65 : 1.9, overflow: "hidden" }]}>
      <View style={[s.cardHead, line, { flexWrap: "wrap", justifyContent: "space-between" }]}>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
        <Text style={[s.meta, stale && { color: c.warning }]}>{stale ? "Last known reading" : period}</Text>
      </View>
      {tools}
      {!rows.length ? <View style={{ padding: 38, gap: 12, alignItems: "center" }}>
        <Ionicons name={icon} size={26} color={c.textSecondary}/>
        <Text style={[s.bodyStrong, { textAlign: "center" }]}>{empty ?? "No readings in this window"}</Text>
      </View> : <>
        <View style={[row, { backgroundColor: c.paper, minHeight: 37 }]}>
          {columns.map((h,i) => <Text key={h} style={[s.meta, { flex: weights[i], fontSize: 11.5 }]}>{h}</Text>)}
          <View style={{ width: 15 }}/>
        </View>
        {visible.map(r => {
          const active = selected === r;
          return <Pressable key={r.id} testID={r.testID ?? "register-" + r.id} accessibilityRole="button" accessibilityState={{ selected: active }}
            aria-selected={active} onPress={() => select(r.id)}
            style={({pressed}) => [row, { minHeight: 60, paddingVertical: 10, backgroundColor: active ? tint(c.primary,.08) : pressed ? c.cardElev : "transparent" }]}>
            {active && <View style={{ position: "absolute", left: 0, width: 3, top: 0, bottom: 0, backgroundColor: c.primary }}/>}
            {r.values.map((v,i) => <Text key={i} style={[s.body, { flex: weights[i], lineHeight: 18, fontVariant: ["tabular-nums"],
              fontWeight: i ? "500" : "600", color: !stale && i === r.accent ? tone(r.level ?? "none").color : c.text }]}>{v}</Text>)}
            <ChevronRight size={15} color={c.textSecondary}/>
          </Pressable>;
        })}
        <View style={[row, { paddingVertical: 11 }]}>
          <MousePointerClick size={15} color={c.textSecondary}/>
          <Text style={[s.meta, { flex: 1 }]}>Select a row to see its details.</Text>
          {many && <Pressable accessibilityRole="button" onPress={() => {expand(!all); if (rows.indexOf(selected) >= 10) select(null);}}>
            <Text style={s.meta}>{all ? "Show fewer" : "Show all " + rows.length}</Text>
          </Pressable>}
        </View>
      </>}
    </View>
    <View nativeID="ops-register-panel" testID="register-detail" style={[s.card, { flex: 1 }]}>
      <View style={[s.cardHead,line]}>
        <Text accessibilityRole="header" style={[s.title, { flex: 1 }]}>{panel}</Text>
        <Ionicons name={icon} size={17} color={c.textSecondary}/>
      </View>
      <View style={[s.cardBody, { gap: 16, paddingTop: 3 }]}>
        {!!selected && <View style={{ backgroundColor: c.cardElev, padding: 15, borderRadius: 8, gap: 6 }}>
          <Text style={s.bodyStrong}>{selected.values[0]}</Text>
          <Text style={s.meta}>{selected.values.slice(1).map((v,i) => columns[i+1] + " " + v).join(" · ")}</Text>
        </View>}
        {selected?.note && <Text style={s.hint}>{selected.note}</Text>}
        {guide && <Text style={s.hint}>{guide}</Text>}
        {selected?.details}
        {link && <Pressable accessibilityRole="button" onPress={() => open(link[0])} style={line}>
          <Text style={[s.bodyStrong, { flexShrink: 1 }]}>Open {link[1]}</Text><ArrowRight size={15} color={c.text}/>
        </Pressable>}
      </View>
    </View>
  </View>;
}
