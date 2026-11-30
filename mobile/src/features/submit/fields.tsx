import { View, Text, TextInput } from "react-native";

export type WheelField =
  | "make" | "fuel_type" | "year_of_production" | "transmission"
  | "model" | "derivative" | "year_registered" | "colour"
  | "service_history"
  // Each recon row's category picker uses "recon_category:<index>".
  | `recon_category:${number}`;

/**
 * Free-text spec field used when the dealer is entering a vehicle
 * manually (see the "Enter manually" toggle on the Submit screen).
 *
 * NOTE: This is intentionally defined at MODULE scope (not inline
 * inside SubmitVehicle) — RN unmounts/remounts a fresh component on
 * every parent render if it's declared inside the parent function,
 * which drops the TextInput's focus and dismisses the on-screen
 * keyboard after every keystroke on real devices. Hoisting it here
 * keeps the component identity stable across re-renders so typing
 * stays smooth. The `styles`/`colors` are passed as props so the
 * component still respects the active theme.
 */
export type ManualTextFieldProps = {
  label: string;
  value: string | null;
  onChange: (v: string) => void;
  testID?: string;
  hint?: string;
  numeric?: boolean;
  maxLength?: number;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  styles: any;
  colors: any;
};

export const ManualTextField = ({
  label,
  value,
  onChange,
  testID,
  hint,
  numeric,
  maxLength,
  autoCapitalize = "words",
  styles,
  colors,
}: ManualTextFieldProps) => (
  <View style={styles.field} testID={testID}>
    <View style={{ flex: 1 }}>
      <Text style={styles.fieldLabel}>{label.toUpperCase()}</Text>
      <TextInput
        value={value ?? ""}
        onChangeText={(t) => onChange(numeric ? t.replace(/[^0-9]/g, "") : t)}
        placeholder={hint || "Type here"}
        placeholderTextColor={colors.textSecondary}
        keyboardType={numeric ? "number-pad" : "default"}
        maxLength={maxLength}
        autoCapitalize={numeric ? "none" : autoCapitalize}
        style={styles.fieldValueInput}
        testID={testID ? `${testID}-input` : undefined}
      />
    </View>
  </View>
);
