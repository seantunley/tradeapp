import { StyleSheet } from "react-native";
import { spacing } from "@/src/theme";

export const stylesPart2 = StyleSheet.create({
  snackbarBtnText: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1,
  },
  // ---- View-toggle toolbar (list ↔ grid + 3/6 cols) ----
  // Same visual language as the toolbar in My Vehicles so both screens
  // feel like sibling views of the same "car list" concept.
  viewToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  viewToggle: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  viewToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  viewToggleText: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
});
