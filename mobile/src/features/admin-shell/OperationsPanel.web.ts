import { deferScreen } from "./deferScreen";

export const OperationsScreen = deferScreen(() =>
  import("@/src/features/operations/OperationsScreen").then(module => module.OperationsScreen),
);
