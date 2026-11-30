import { View, Text } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { type PublicSubmission, fmtZAR } from "@/src/features/public-leads/model";

// -----------------------------------------------------------------------------
// Sub-components
// -----------------------------------------------------------------------------
export function StatusBadge({ sub, colors }: { sub: PublicSubmission; colors: Palette }) {
  let label = "Pending";
  let bg = colors.warning;
  if (sub.delivered_email_at || sub.delivered_whatsapp_at) {
    label = "Delivered";
    bg = colors.success;
  } else if (sub.status === "priced") {
    label = "Priced";
    bg = colors.primary;
  }
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: bg }}>
      <Text style={{ color: "#FFFFFF", fontSize: 10, letterSpacing: 1.2, fontWeight: "800" }}>
        {label.toUpperCase()}
      </Text>
    </View>
  );
}

export function SectionTitle({ title, colors }: { title: string; colors: Palette }) {
  return (
    <Text
      style={{
        fontSize: 11,
        letterSpacing: 1.5,
        fontWeight: "700",
        color: colors.textSecondary,
        marginTop: 20,
        marginBottom: 10,
        textTransform: "uppercase",
      }}
    >
      {title}
    </Text>
  );
}

export function KV({
  label,
  value,
  mono,
  wide,
  colors,
}: {
  label: string;
  value?: string | number | null;
  mono?: boolean;
  wide?: boolean;
  colors: Palette;
}) {
  return (
    <View style={[{ width: "50%", paddingRight: 12, marginBottom: 10 }, wide && { width: "100%" }]}>
      <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 2, letterSpacing: 0.5 }}>{label}</Text>
      <Text
        style={[
          { color: colors.text, fontSize: 14, fontWeight: "500" },
          mono && { fontFamily: fonts.number, fontVariant: ["tabular-nums"] as any },
        ]}
      >
        {value ?? "—"}
      </Text>
    </View>
  );
}

export function KredoBox({
  label,
  value,
  colors,
  accent,
}: {
  label: string;
  value?: number | null;
  colors: Palette;
  accent?: string;
}) {
  const border = accent || colors.border;
  return (
    <View style={{
      flexBasis: "30%",
      flexGrow: 1,
      minWidth: 90,
      borderWidth: 1,
      borderColor: border,
      borderRadius: 8,
      padding: 10,
      backgroundColor: colors.paper,
    }}>
      <Text style={{
        color: colors.textSecondary,
        fontSize: 10,
        letterSpacing: 1,
        textTransform: "uppercase",
        fontWeight: "700",
      }}>{label}</Text>
      <Text style={{
        color: accent || colors.text,
        fontSize: 15,
        fontWeight: "800",
        marginTop: 4,
        fontFamily: fonts.number,
      }}>{value != null ? fmtZAR(value) : "—"}</Text>
    </View>
  );
}

export function ChannelToggle({
  active,
  onToggle,
  icon,
  label,
  hint,
  colors,
}: {
  active: boolean;
  onToggle: () => void;
  icon: any;
  label: string;
  hint?: string;
  colors: Palette;
}) {
  return (
    <TouchableOpacity
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          padding: 12,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 10,
          minWidth: 240,
          flex: 1,
          gap: 10,
          backgroundColor: colors.card,
        },
        active && { borderColor: colors.primary, backgroundColor: colors.primary + "12" },
      ]}
      onPress={onToggle}
      activeOpacity={0.85}
    >
      <View
        style={[
          {
            width: 32,
            height: 32,
            borderRadius: 8,
            backgroundColor: colors.paper,
            alignItems: "center",
            justifyContent: "center",
          },
          active && { backgroundColor: colors.primary },
        ]}
      >
        <Ionicons name={icon} size={16} color={active ? colors.onPrimary : colors.text} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: colors.text }}>{label}</Text>
        {hint ? (
          <Text style={{ fontSize: 12, color: colors.textSecondary }} numberOfLines={1}>
            {hint}
          </Text>
        ) : null}
      </View>
      <View
        style={[
          {
            width: 20,
            height: 20,
            borderRadius: 6,
            borderWidth: 1.5,
            borderColor: colors.textSecondary,
            alignItems: "center",
            justifyContent: "center",
          },
          active && { backgroundColor: colors.primary, borderColor: colors.primary },
        ]}
      >
        {active ? <Ionicons name="checkmark" size={12} color={colors.onPrimary} /> : null}
      </View>
    </TouchableOpacity>
  );
}
