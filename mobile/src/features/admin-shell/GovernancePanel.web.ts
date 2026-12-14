import { deferScreen } from "./deferScreen";

export default deferScreen(() =>
  import("@/src/features/governance/GovernanceScreen").then(module => module.default),
);
