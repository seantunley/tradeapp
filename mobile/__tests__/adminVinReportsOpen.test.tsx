/** #487: on the admin car page, each delivered VIN-linked report opens its PDF (the one the dealer gets) through the
 *  shared safe opener; a report not yet delivered has no button. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockOpen = jest.fn<(...a: any[]) => Promise<string>>();
jest.mock("@/src/utils/authedPdf", () => ({ openAuthedPdfWeb: (...a: any[]) => mockOpen(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: () => {}, info: () => {} } }));
jest.mock("@/src/components/ComparableListingsCard", () => () => null);
jest.mock("@/src/components/WeBuyCarsListingsCard", () => () => null);
jest.mock("lucide-react-native/icons/file-text", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/features/admin-shell/ui", () => {
  const React = require("react");
  const { Pressable, Text, View } = require("react-native");
  return {
    useAdminUi: () => ({ c: {} }),
    Badge: ({ label }: any) => React.createElement(Text, null, label),
    Card: ({ children }: any) => React.createElement(View, null, children),
    Button: ({ label, onPress, disabled, testID }: any) =>
      React.createElement(Pressable, { testID, onPress: disabled ? undefined : onPress }, React.createElement(Text, null, label)),
    Table: ({ columns, rows, rowKey }: any) => React.createElement(View, null, rows.map((r: any) =>
      React.createElement(View, { key: rowKey(r) }, columns.map((c: any) => React.createElement(View, { key: c.key }, c.render(r)))))),
  };
});

import { OrderedReports } from "@/src/features/admin-dashboard/sections/car/ReportsTab";

beforeEach(() => {
  mockOpen.mockReset();
});

describe("admin VIN-linked reports", () => {
  it("opens a delivered report's PDF, and offers nothing for one not delivered", async () => {
    mockOpen.mockResolvedValue("opened");
    const selected = {
      id: "sub-1", make_name: "Suzuki", model_name: "Jimny",
      report_orders: [
        { id: "o1", type: "kredo_vin_history", name: "Accident / Claim History", status: "delivered", ordered_at: "2026-12-05T08:24:44Z" },
        { id: "o2", type: "bmw_options", status: "pending" },
      ],
    };
    await render(<OrderedReports screen={{ selected } as any} />);
    expect(screen.queryByTestId("admin-report-open-bmw_options")).toBeNull();
    await fireEvent.press(screen.getByTestId("admin-report-open-kredo_vin_history"));
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0][0]).toMatch(/^\/api\/submissions\/sub-1\/reports\/kredo_vin_history\.pdf\?t=\d+$/);
    expect(typeof (mockOpen.mock.calls[0][1] as any).isCurrent).toBe("function");
  });
});
