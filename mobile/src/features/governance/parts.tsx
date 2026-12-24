/** Small pieces the audit and log panels share: filter chips, text fields, the date range, key-value detail rows. */
import React from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useAdminUi, type Tone, toneColors } from "@/src/features/admin-shell/ui";
import { RANGES, rangeProblem, type Range, type RangeKey } from "./data";

export function Chips<T extends string>({ label, options, value, onChange, testID }: {
  label: string; options: { value: T; label: string; tone?: Tone }[]; value: T; onChange: (v: T) => void; testID?: string;
}) {
  const { c } = useAdminUi();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500", marginRight: 2 }}>{label}</Text>
      {options.map((o) => {
        const on = o.value === value;
        const tone = o.tone ? toneColors(c, o.tone) : null;
        return (
          <Pressable key={o.value} testID={testID ? `${testID}-${o.value}` : undefined} accessibilityRole="radio"
            accessibilityState={{ checked: on }} onPress={() => onChange(o.value)}
            style={{ paddingHorizontal: 10, minHeight: 28, justifyContent: "center", borderRadius: 999, borderWidth: 1,
              borderColor: on ? c.primary : c.borderLight, backgroundColor: on ? c.primary : c.card }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: on ? c.onPrimary : tone ? tone.fg : c.text }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Field({ label, value, onChange, onSubmit, placeholder, width = 180, invalid, testID }: {
  label: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; placeholder?: string; width?: number; invalid?: boolean; testID?: string;
}) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>{label}</Text>
      <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChange} onSubmitEditing={onSubmit}
        placeholder={placeholder} placeholderTextColor={c.textDisabled} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        style={{ width, minHeight: 34, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: invalid ? c.danger : c.borderLight,
          backgroundColor: c.inputBg, color: c.text, fontSize: 13 }} />
    </View>
  );
}

export function RangePicker({ value, onChange, testID }: { value: Range; onChange: (r: Range) => void; testID?: string }) {
  const { c } = useAdminUi();
  const bad = rangeProblem(value);
  return (
    <View style={{ gap: 8 }}>
      <Chips<RangeKey> label="Period" testID={testID} options={RANGES} value={value.key} onChange={(key) => onChange({ ...value, key })} />
      {value.key === "custom" ? (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Field label="From (YYYY-MM-DD)" width={150} value={value.from} invalid={bad?.from} onChange={(from) => onChange({ ...value, from })} testID={testID ? `${testID}-from` : undefined} />
          <Field label="To (YYYY-MM-DD)" width={150} value={value.to} invalid={bad?.to} onChange={(to) => onChange({ ...value, to })} testID={testID ? `${testID}-to` : undefined} />
        </View>
      ) : null}
      {bad ? (
        <Text testID={testID ? `${testID}-problem` : undefined} accessibilityLiveRegion="polite" style={{ color: c.danger, fontSize: 12 }}>
          {`${bad.from && bad.to ? "From and To need real dates" : bad.from ? "From needs a real date" : "To needs a real date"}, like 2026-12-31, or leave blank. Nothing is loaded until then.`}
        </Text>
      ) : null}
    </View>
  );
}

/** One "label: value" line of an entry's detail; nothing is rendered for an empty value. */
export function Line({ label, value, mono }: { label: string; value?: React.ReactNode; mono?: boolean }) {
  const { c } = useAdminUi();
  if (value === null || value === undefined || value === "") return null;
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
      <Text style={{ width: 120, color: c.textSecondary, fontSize: 12 }}>{label}</Text>
      <Text selectable style={{ flex: 1, color: c.text, fontSize: 12, fontFamily: mono ? "monospace" : undefined }}>{value}</Text>
    </View>
  );
}

const show = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));

/** An update's changed fields, before and after, side by side. */
export function Changes({ changes }: { changes?: Record<string, [unknown, unknown]> | null }) {
  const { c } = useAdminUi();
  const fields = Object.entries(changes || {});
  if (!fields.length) return null;
  const head = { color: c.textSecondary, fontSize: 11, fontWeight: "600" as const };
  return (
    <View testID="audit-changes" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", padding: 8, backgroundColor: c.cardElev }}>
        <Text style={[head, { flex: 1 }]}>Field</Text><Text style={[head, { flex: 2 }]}>Before</Text><Text style={[head, { flex: 2 }]}>After</Text>
      </View>
      {fields.map(([field, pair]) => (
        <View key={field} style={{ flexDirection: "row", padding: 8, borderTopWidth: 1, borderTopColor: c.border }}>
          <Text selectable style={{ flex: 1, color: c.text, fontSize: 12, fontWeight: "600" }}>{field}</Text>
          <Text selectable style={{ flex: 2, color: c.textSecondary, fontSize: 12, paddingRight: 8 }}>{show(Array.isArray(pair) ? pair[0] : null)}</Text>
          <Text selectable style={{ flex: 2, color: c.text, fontSize: 12 }}>{show(Array.isArray(pair) ? pair[1] : pair)}</Text>
        </View>
      ))}
    </View>
  );
}

export function Json({ value }: { value: unknown }) {
  const { c } = useAdminUi();
  if (value === null || value === undefined || (typeof value === "object" && !Object.keys(value as object).length)) return null;
  return (
    <Text selectable style={{ fontFamily: "monospace", fontSize: 11, color: c.text, backgroundColor: c.cardElev, padding: 8, borderRadius: 8 }}>
      {JSON.stringify(value, null, 2)}
    </Text>
  );
}

export function Problem({ text }: { text: string | null }) {
  const { c } = useAdminUi();
  if (!text) return null;
  return (
    <View accessibilityRole="alert" testID="governance-error" style={{ padding: 12, borderRadius: 8, backgroundColor: c.dangerBg, marginBottom: 12 }}>
      <Text style={{ color: c.danger, fontSize: 13, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}
