import { deferScreen } from "./deferScreen";

export default deferScreen(() =>
  import("@/src/components/WebAdminDashboard").then(module => module.default),
);
