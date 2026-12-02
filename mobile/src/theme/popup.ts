import { Platform } from "react-native";

/**
 * Pop-up modal layout (owner decision, 2 December 2026: pop-ups, never sheets sliding up from the bottom).
 * A centred card that stands clearly in front of the page: the page dims (and blurs, on the web), the card is a
 * lighter raised surface with a fine edge and a deep shadow, up to 560 wide and 90% of the screen high.
 * `backdrop: { ...popupBackdrop }`, `card: { ...popupCard(colors), … }`.
 */
export const popupBackdrop = {
  flex: 1,
  justifyContent: "center",
  alignItems: "center",
  padding: 16,
  backgroundColor: "rgba(0,0,0,0.6)",
  ...(Platform.OS === "web" ? ({ backdropFilter: "blur(8px)" } as object) : {}),
} as const;

type Surface = { popup?: string; popupBorder?: string; cardElev?: string; card?: string };

/** The card: the theme's pop-up surface (lighter than any page), falling back to its raised card colour. */
export function popupCard(c: Surface) {
  return {
    width: "100%",
    maxWidth: 560,
    maxHeight: "90%",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: c.popup ?? c.cardElev ?? c.card,
    borderWidth: 1,
    borderColor: c.popupBorder ?? "rgba(255,255,255,0.14)",
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 16 },
    elevation: 16,
  } as const;
}
