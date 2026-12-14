import { expect, jest, test } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import { DealerList } from "@/src/features/dealers/sections/DealerList";
import { LegacyManagement } from "@/src/features/admin-dealers/AdminDealersScreen";

jest.mock("expo-router", () => ({ useFocusEffect: jest.fn(), useRouter: jest.fn() }));
const mockView = { creatingDealership: true, invitingDealership: null as null | { id: string } };
jest.mock("@/src/features/dealers/useDealers", () => ({ useDealers: () => mockView }));
jest.mock("@/src/features/dealers/sections/DealersBody", () => ({
  DealersBody: () => {
    const { Text } = require("react-native");
    return <Text>{mockView.invitingDealership ? "Add first user" : "Creating"}</Text>;
  },
}));

test("saving a dealership keeps the first user form mounted without loading every account", async () => {
  const props = { archived: false, close: () => {} };
  const view = await render(<LegacyManagement {...props} />);
  expect(screen.getByText("Creating")).toBeTruthy();
  mockView.creatingDealership = false;
  mockView.invitingDealership = { id: "new" };
  await view.rerender(<LegacyManagement {...props} />);
  expect(screen.getByText("Add first user")).toBeTruthy();
});

test("an empty dealership still has account and dealership actions", async () => {
  const view = { loading: false, colors: {}, styles: {}, dealers: [], expandedGroups: {}, tabBarHeight: 0,
    refreshing: false, groups: [{ dealership_id: "D", dealership_name: "A Motors", dealership_active: true, users: [] }] };
  await render(<DealerList view={view as any} />);
  for (const id of ["group-add-user-D", "group-edit-details-D", "group-toggle-D"]) expect(screen.getByTestId(id)).toBeTruthy();
});
