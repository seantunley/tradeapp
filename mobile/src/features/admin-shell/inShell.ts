import { createContext, useContext } from "react";

/** True for routes drawn inside the wide admin shell, where the cockpit dashboard already is the "/" screen. */
export const InAdminShell = createContext(false);
export const useInAdminShell = () => useContext(InAdminShell);
