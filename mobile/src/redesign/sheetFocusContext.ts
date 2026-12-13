import { createContext } from "react";

/** Legacy popups inside a Sheet temporarily own keyboard focus and Escape. */
export const SheetFocusContext = createContext<(() => () => void) | null>(null);
