import { deferScreen } from "@/src/features/admin-shell/deferScreen";

export const HomeScreen = deferScreen(() => import("./AdminHome").then(module => module.default));
