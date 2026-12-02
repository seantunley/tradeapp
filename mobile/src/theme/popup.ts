/**
 * Pop-up modal layout (owner decision, 2 December 2026: pop-ups, never sheets sliding up from the bottom).
 * A centred card on a dimmed backdrop: up to 560 wide and 90% of the screen high, rounded on every corner.
 * Spread into a modal's styles and keep its own colours: `backdrop: { ...popupBackdrop, backgroundColor: … }`.
 */
export const popupBackdrop = { flex: 1, justifyContent: "center", alignItems: "center", padding: 16 } as const;
export const popupCard = { width: "100%", maxWidth: 560, maxHeight: "90%", borderRadius: 16, overflow: "hidden" } as const;
