/**
 * Trade-flow redesign, step 2: recording an outcome on the owner's car. The desktop rail and the phone sheet send the
 * deal endpoint the buyer, agreed price or reason; save waits until the choice is complete; dealers who aren't
 * managers read the outcome but can't record it. The backend is mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import { useTradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { OutcomeRail } from "@/src/features/vehicle/trade/OutcomeRail";
import { OutcomeSheet } from "@/src/features/vehicle/trade/OutcomeSheet";

const mockCalls: { path: string; body: any }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { body?: string } = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, body });
    return { deal: { ...body }, profit: {} };
  }),
}));

const covers = [
  { id: "c1", price_zar: 338000, created_at: "2026-12-03T08:00:00Z", agent_name: "Sipho Ndlovu", agent_dealership_name: "McCarthy Toyota" },
  { id: "c2", price_zar: 331500, created_at: "2026-12-03T05:00:00Z", agent_name: "Annelie van Wyk", agent_dealership_name: "CMH Toyota" },
];

function view(over: Record<string, unknown> = {}) {
  return {
    sub: { id: "s1", reference: "TA-1", status: "priced", price: 330000, created_at: new Date().toISOString(), deal: null },
    coverOffers: covers, setSub: jest.fn(), setDealDoneOptimistic: jest.fn(), effectiveDealDone: null, canEditDealerOffer: true,
    ...over,
  } as any;
}

function Rail({ v }: { v: any }) {
  const o = useTradeOutcome(v);
  return <OutcomeRail view={v} outcome={o} />;
}

// The screen opens the sheet from a button; a press is applied before the next query, where opening it from an
// effect raced the slower CI runner.
function Sheet({ v }: { v: any }) {
  const o = useTradeOutcome(v);
  return (
    <>
      <Text testID="open-sheet" onPress={o.sheet.show}>Record outcome</Text>
      <OutcomeSheet outcome={o} />
    </>
  );
}

async function openSheet(v: any) {
  await render(<Sheet v={v} />);
  await fireEvent.press(screen.getByTestId("open-sheet"));
}

beforeEach(() => { mockCalls.length = 0; });

describe("desktop rail (1a)", () => {
  test("deal done: the highest cover is preselected; save sends buyer and price", async () => {
    const v = view();
    await render(<Rail v={v} />);
    expect(screen.getByTestId("trade-outcome-save").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByTestId("trade-outcome-done"));
    await fireEvent.press(screen.getByTestId("trade-buyer-c2"));
    expect(screen.getByText("Save: sold to Annelie van Wyk")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("trade-outcome-save"));
    await waitFor(() => expect(mockCalls).toHaveLength(1));
    expect(mockCalls[0]).toEqual({ path: "/api/submissions/s1/deal",
      body: { done: true, buyer: { kind: "cover", cover_id: "c2" }, final_price_zar: 331500 } });
    expect(v.setDealDoneOptimistic).toHaveBeenCalledWith(true);   // the board and counters move at once
  });

  test("no deal waits for a reason", async () => {
    await render(<Rail v={view()} />);
    await fireEvent.press(screen.getByTestId("trade-outcome-nodeal"));
    expect(screen.getByTestId("trade-outcome-save").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByTestId("trade-reason-Covers too low"));
    await fireEvent.press(screen.getByTestId("trade-outcome-save"));
    await waitFor(() => expect(mockCalls[0]?.body).toEqual({ done: false, no_deal_reason: "Covers too low" }));
  });

  test("a saved outcome shows with Change outcome", async () => {
    const deal = { final_price_zar: 335000, buyer: { kind: "cover", name: "Sipho Ndlovu", dealership: "McCarthy Toyota" } };
    await render(<Rail v={view({ effectiveDealDone: true, sub: { ...view().sub, deal } })} />);
    expect(screen.getByText("Sold to Sipho Ndlovu · McCarthy Toyota")).toBeTruthy();
    expect(screen.getByTestId("trade-outcome-change")).toBeTruthy();
  });

  test("a dealer who isn't a manager only reads the outcome", async () => {
    await render(<Rail v={view({ canEditDealerOffer: false })} />);
    expect(screen.queryByTestId("trade-outcome-save")).toBeNull();
    expect(screen.getByText(/A manager on your dealership records the outcome/)).toBeTruthy();
  });
});

describe("phone sheet (1d)", () => {
  test("Deal done → who bought it → agreed price → save", async () => {
    await openSheet(view());
    await fireEvent.press(screen.getByTestId("trade-sheet-done"));
    await fireEvent.press(screen.getByTestId("trade-sheet-buyer-other"));   // a dealer outside TradeAPP: no price yet
    expect(screen.getByTestId("trade-sheet-save").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(screen.getByTestId("trade-sheet-price"), "R 300 000");
    await fireEvent.press(screen.getByTestId("trade-sheet-save"));
    await waitFor(() => expect(mockCalls[0]?.body).toEqual({ done: true, buyer: { kind: "other" }, final_price_zar: 300000 }));
  });

  test("No deal → what happened → save", async () => {
    await openSheet(view());
    await fireEvent.press(screen.getByTestId("trade-sheet-nodeal"));
    await fireEvent.press(screen.getByTestId("trade-sheet-reason-Kept it for stock"));
    await fireEvent.press(screen.getByTestId("trade-sheet-save"));
    await waitFor(() => expect(mockCalls[0]?.body).toEqual({ done: false, no_deal_reason: "Kept it for stock" }));
  });
});
