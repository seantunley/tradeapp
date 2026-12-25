/**
 * The raw VIN, end to end (#456, review of #500): what the dealer typed or pasted is what the one VIN rule judges, at Get
 * cover and at Submit step 1; nothing is upper-cased first ("ß" must never become "SS"), and only the canonical
 * typedVin() form is handed on, after the raw text passes.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import React from "react";

import { PROVINCES } from "@/src/features/dealers/addressLines";
import { quoteKey } from "@/src/features/submit/useTuQuote";
import { GetCoverDesktop } from "@/src/redesign/getcover/GetCoverDesktop";
import { StepVehicle } from "@/src/redesign/submit/StepVehicle";
import { useScanLink } from "@/src/redesign/submit/useScanLink";
import { typedVin, VIN_RULE, vinProblem } from "@/src/utils/vin";

const PASTED_BAD = "WVWZZZ1KZAW0000ß"; // upper-cased, "ß" becomes "SS" and the 17 characters would pass
const PASTED_GOOD = " wvwzzz6rzey 000125 ";
const CANONICAL = "WVWZZZ6RZEY000125";

const mockPush = jest.fn();
const mockWarning = jest.fn();
let mockParams: Record<string, string | undefined> = {};
jest.mock("@/src/api", () => ({ apiFetch: () => new Promise(() => {}) })); // lists and scan links never answer here
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer", dealer_info: { phone: "082 555 0142" } } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/components/feedback/toast", () => ({ subscribeToasts: () => () => {}, toast: { error: jest.fn(), warning: (...a: unknown[]) => mockWarning(...a) } }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null, HeaderActions: () => null }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  const router = { push: (...a: unknown[]) => mockPush(...a) };
  return {
    useRouter: () => router,
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
    useLocalSearchParams: () => mockParams,
  };
});

beforeEach(() => { mockPush.mockClear(); mockWarning.mockClear(); mockParams = {}; });

describe("Get cover, Enter it yourself", () => {
  it("refuses a pasted VIN that only passes once upper-cased", async () => {
    await render(<GetCoverDesktop />);
    await fireEvent.changeText(screen.getByTestId("enter-vin"), PASTED_BAD);
    expect(screen.getByTestId("enter-vin").props.value).toBe(PASTED_BAD); // the field keeps what was pasted
    expect(screen.getByTestId("enter-continue").props.accessibilityState.disabled).toBe(true);
    await act(async () => { screen.getByTestId("enter-vin").props.onSubmitEditing(); }); // Enter
    expect(mockWarning).toHaveBeenCalledWith("Check the VIN", VIN_RULE);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("accepts a spaced lower-case VIN and hands Submit its canonical form", async () => {
    await render(<GetCoverDesktop />);
    await fireEvent.changeText(screen.getByTestId("enter-vin"), PASTED_GOOD);
    await act(async () => { fireEvent.press(screen.getByTestId("enter-continue")); });
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^/submit\\?new=\\w+&reg=&vin=${CANONICAL}$`)));
  });
});

describe("Submit step 1", () => {
  const vmFor = (setVin: (v: string) => void) => ({
    vin: "TBC", engineNo: "TBC", manualLicenseNumber: "", setVin, setManualLicenseNumber: jest.fn(), setEngineNo: jest.fn(),
    licenseDiskInfo: null, scannedIdentity: false, webScanning: false, webScanError: null, manualEntry: false,
    yearOfProduction: null, yearRegistered: null, make: null, model: null, derivative: null, colour: null, mileage: "", bodyType: null, unseen: false,
    setYearRegistered: jest.fn(), setColour: jest.fn(), setMileage: jest.fn(), setBodyType: jest.fn(), setUnseen: jest.fn(), setManualEntry: jest.fn(),
    extrasFitted: [], extrasOther: "", setExtrasFitted: jest.fn(), setExtrasOther: jest.fn(), // Retained draft fields; extras input is retired
  }) as any;
  const cat = { values: {}, options: () => [], setters: {}, pick: jest.fn(), invalidate: jest.fn(), mmCode: null } as any;

  it("shows every missing detail after Continue and clears individual messages as fields become valid", async () => {
    const vm = vmFor(jest.fn());
    const step = (attempt: number) => <StepVehicle vm={vm} cat={cat} cols={1} forId={null} linked={null} attempt={attempt} />;
    const view = await render(step(0));
    expect(screen.getByTestId("pick-make").props.accessibilityLabel).toBe("Make, required");
    expect(screen.getByTestId("mileage").props.accessibilityLabel).toBe("Current mileage (km), required");
    expect(screen.queryByTestId("submit-error")).toBeNull();
    await view.rerender(step(1));
    expect(screen.getByTestId("submit-error").props.children).toContain("Check 10 fields");
    expect(screen.getByText("Choose the body type.")).toBeTruthy();
    expect(screen.getByText("Choose a colour or scan the licence disc.")).toBeTruthy();
    expect(screen.getByText("Enter the current mileage.")).toBeTruthy();
    vm.vin = PASTED_BAD;
    vm.bodyType = "SUV";
    vm.yearRegistered = 2010;
    vm.variantYearRange = { min: 2011, max: 2015 };
    await view.rerender(step(1));
    expect(screen.queryByText("Choose the body type.")).toBeNull();
    expect(screen.getByText(`Check the VIN. ${VIN_RULE}`)).toBeTruthy();
    expect(screen.getByText(/^Registration year cannot/)).toBeTruthy();
    vm.vin = PASTED_GOOD;
    vm.manualEntry = true;
    vm.manualLicenseNumber = "X".repeat(21);
    vm.yearOfProduction = 20;
    await view.rerender(step(1));
    expect(screen.getByTestId("manual-make").props.accessibilityLabel).toBe("Make, required");
    expect(screen.getByText("Use up to 20 characters for the registration.")).toBeTruthy();
    expect(screen.getByText("Enter a four-digit year of production.")).toBeTruthy();
    expect(screen.queryByText(/^Registration year cannot/)).toBeNull();
    expect(screen.queryByText(/^Check the VIN/)).toBeNull();
    expect(screen.queryByText("Choose a colour or scan the licence disc.")).toBeNull();
  });

  it("keeps the VIN field's raw text, so the step's VIN rule refuses the pasted one and passes the spaced one", async () => {
    const setVin = jest.fn<(v: string) => void>();
    await render(<StepVehicle vm={vmFor(setVin)} cat={cat} cols={1} forId={null} linked={null} />);
    await fireEvent.changeText(screen.getByTestId("vin"), PASTED_BAD);
    await fireEvent.changeText(screen.getByTestId("vin"), PASTED_GOOD);
    expect(setVin.mock.calls.map((c) => c[0])).toEqual([PASTED_BAD, PASTED_GOOD]); // never upper-cased or cut
    // validateStep(1) runs vinProblem on vm.vin (usePhotosAndRecon, #457): the step is refused or allowed on the raw text.
    expect(vinProblem(PASTED_BAD)).toBe(VIN_RULE);
    expect(vinProblem(PASTED_GOOD)).toBeNull();
    expect(typedVin(PASTED_GOOD)).toBe(CANONICAL); // what useSubmitAction sends
  });

  it("does not show the retired extras input on phone or desktop layouts", async () => {
    for (const cols of [1, 3]) {
      const view = await render(<StepVehicle vm={vmFor(jest.fn())} cat={cat} cols={cols} forId={null} linked={null} />);
      expect(screen.queryByText("Extras fitted")).toBeNull();
      expect(screen.queryByTestId("extra-Canopy")).toBeNull();
      expect(screen.queryByTestId("extras-other")).toBeNull();
      await view.unmount();
    }
  });

  it("offers the nine provinces, with the one picked for this car shown (#1558)", async () => {
    const vm = { ...vmFor(jest.fn()), province: null, setProvince: jest.fn() } as any;
    const step = () => <StepVehicle vm={vm} cat={cat} cols={1} forId={null} linked={null} />;
    const view = await render(step());
    const shown = () => screen.getByTestId("pick-province").props.accessibilityValue.text;
    expect(shown()).toBe("Choose a province"); // this dealer's dealership has none
    await fireEvent.press(screen.getByTestId("pick-province"));
    for (const name of PROVINCES) expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    expect(PROVINCES).toHaveLength(9);
    vm.province = "Limpopo";
    await view.rerender(step());
    expect(shown()).toBe("Limpopo");
  });

  it("takes Get cover's VIN as it came, without upper-casing it", async () => {
    const setVin = jest.fn<(v: string) => void>();
    const vm = { setVin, setManualLicenseNumber: jest.fn(), applyLicenseDiskParsed: jest.fn(),
      formEpoch: { current: 0 }, submittedModalOpen: false } as any;
    mockParams = { vin: PASTED_BAD };
    await renderHook(() => useScanLink(vm, jest.fn()));
    expect(setVin).toHaveBeenCalledWith(PASTED_BAD);
    expect(vinProblem(PASTED_BAD)).toBe(VIN_RULE);
  });

  it("never asks TransUnion about a VIN that only passes once upper-cased", () => {
    expect(quoteKey({ vin: PASTED_BAD, plate: "CA 123-456", mileage: "1000", year: 2020 })).toBeNull();
    expect(quoteKey({ vin: PASTED_GOOD, plate: "CA 123-456", mileage: "1000", year: 2020 })).toBe(`${CANONICAL}|CA123-456|1000|2020`);
  });
});
