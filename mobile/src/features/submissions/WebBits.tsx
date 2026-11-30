import { View, Text, TextInput } from "react-native";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";

// ─── Rev C (Feb-2026) web-only helpers + styles ─────────────────────
// Lives at module scope so the hooks inside the component body don't
// trigger a re-create on every render. All consumed exclusively by
// the dealer desktop web early-return branch above; native + narrow
// web + admin desktop never touch these.
export function TextInputProxy(props: {
  value: string;
  onChangeText: (t: string) => void;
  placeholder: string;
  placeholderColor: string;
  testID: string;
}) {
  return (
    <TextInput
      value={props.value}
      onChangeText={props.onChangeText}
      placeholder={props.placeholder}
      placeholderTextColor={props.placeholderColor}
      testID={props.testID}
      style={webDeskStyles.searchInput as any}
    />
  );
}

export function WebQuickKV({ label, value }: { label: string; value: string }) {
  return (
    <View style={webDeskStyles.quickKV}>
      <Text style={webDeskStyles.quickKVLabel}>{label}</Text>
      <Text style={webDeskStyles.quickKVValue}>{value || "—"}</Text>
    </View>
  );
}
