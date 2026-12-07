/** No personal data for dealers (owner decision, 7 December 2026; #467): the owner timeline numbers owners, oldest
 *  first, and never shows a name, even one the server still sends. */
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";

jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ children }: any) => <>{children}</> }));

import OwnerTimelineModal from "@/src/components/vehicle/OwnerTimelineModal";

describe("owner timeline", () => {
  it("numbers owners and shows no names", async () => {
    await render(
      <OwnerTimelineModal visible onClose={() => {}} colors={{}} count={2}
        timeline={[{ name: "SMITH", kind: "current", date_iso: "2026-04-14" }, { kind: "previous", date_iso: "2020-11-25" }]} />,
    );
    expect(screen.getByText("Owner 2")).toBeTruthy();  // the current owner, newest
    expect(screen.getByText("Owner 1")).toBeTruthy();
    expect(screen.queryByText("SMITH")).toBeNull();
  });
});
