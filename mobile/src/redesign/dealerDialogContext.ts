import { createContext, useContext } from "react";

export type DealerDialog = "profile" | "help" | "settings";
export const DealerDialogContext = createContext<((dialog: DealerDialog) => void) | null>(null);
export const useDealerDialog = () => useContext(DealerDialogContext);
