/** L36 (#1499): the admin phone's TransUnion lookup sent no mileage and no year, so its values were for a car with 0 km. */
import { expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockFetch = jest.fn(async (_path: string, _init?: { body?: string }) => ({ mm_code: "MM1", trade: 100000, retail: 120000, result_code: null, fetched_at: null, guide: "2027-01" }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { body?: string }) => mockFetch(path, init) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";

it("asks for the year and the mileage, and sends both", async () => {
  await render(<TuValuesGuideModal visible onClose={() => {}} />);
  const type = (id: string, text: string) => fireEvent.changeText(screen.getByTestId(id), text);
  await type("tu-guide-vin-input", "wbacv62080ln45065");
  await type("tu-guide-plate-input", "ca 123456");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();
  await type("tu-guide-year-input", "2020");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();
  await type("tu-guide-km-input", "85 000");
  await fireEvent.press(screen.getByTestId("tu-guide-fetch-btn"));
  expect(JSON.parse(mockFetch.mock.calls[0][1]?.body ?? "")).toEqual({ vin: "WBACV62080LN45065", reg: "CA123456", manufacture_year: 2020, mileage: 85000 });
  expect((await screen.findByTestId("tu-guide-month"))).toHaveTextContent(/January 2027/); // the guide the values are from (#1593)
});
