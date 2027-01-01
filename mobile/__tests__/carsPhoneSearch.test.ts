import { expect, test } from "@jest/globals";
import { carsPhoneSearch, offerCarsPhoneSearch } from "@/src/features/vehicle/carsPhoneSearch";
import { siteNames } from "@/src/features/vehicle/liveListingsNames";

test("Cars.co.za starts with the car's year and local gearbox, using the site's own names", () => {
  const vw = siteNames("carscoza", "VOLKSWAGEN", "T-CROSS", "1.0 TSI Comfortline DSG")!;
  expect(carsPhoneSearch(vw, 2019, 2019, 2024, "DSG")).toEqual({
    url: "https://www.cars.co.za/usedcars/?make_model=Volkswagen%5BT-Cross%5D&year=2019-2019&transmission=Automatic",
    gear: "Automatic", yearLabel: "2019", model: "T-Cross",
  });
  const rover = siteNames("carscoza", "LAND ROVER", "RANGE ROVER", "SPORT 5.0 V8 S/C HSE DYNAMIC")!;
  expect(carsPhoneSearch(rover, 2015, 2013, 2017, "AUTOMATIC", "SPORT 5.0 V8 S/C HSE DYNAMIC")?.url).toBe(
    "https://www.cars.co.za/usedcars/?make_model=Land+Rover%5BRange+Rover+Sport%5D&year=2015-2015&transmission=Automatic");
  expect(carsPhoneSearch(rover, 2015, null, null, "Auto", "5.0 V8 Vogue")?.model).toBe("Range Rover");
});

test("Cars.co.za accepts only public vehicle filters and a valid year", () => {
  const names = { make: "Toyota", model: "Hilux", submission_id: "never-send", vin: "never-send" };
  expect(carsPhoneSearch(names, null, 2020, 2022, "manual")?.url).toBe(
    "https://www.cars.co.za/usedcars/?make_model=Toyota%5BHilux%5D&year=2020-2022&transmission=Manual");
  expect(carsPhoneSearch({ ...names, model: "free text" }, 2020)).toBeNull();
  expect(carsPhoneSearch({ ...names, make: "constructor" }, 2020)).toBeNull();
  expect(carsPhoneSearch(names, 2019, 2018, 2020, "unknown")?.url).toMatch(/year=2019-2019$/);
  expect(carsPhoneSearch(names, null, null)).toBeNull();
  expect(carsPhoneSearch(names, NaN, 10000)).toBeNull();
  expect(carsPhoneSearch({ ...names, model: "A][B" }, 2020)).toBeNull();
});

test("only a phone browser or phone PWA can show the mobile provider view", () => {
  const isMarketPhone = (wide: boolean, agent: string, coarse: boolean) =>
    offerCarsPhoneSearch("carscoza", { status: "unavailable" }, wide, agent, coarse);
  expect(isMarketPhone(false, "iPhone", true)).toBe(true);
  expect(isMarketPhone(false, "Android 14 Mobile", true)).toBe(true);
  expect(isMarketPhone(false, "Windows", true)).toBe(false);
  expect(isMarketPhone(false, "iPad", true)).toBe(false);
  expect(isMarketPhone(true, "Android 14 Mobile", true)).toBe(false);
  expect(isMarketPhone(false, "iPhone", false)).toBe(false);
});

test("keep the normal results, other providers, queue, disabled and error states", () => {
  const offer = (site: string, status?: string, reason?: string) =>
    offerCarsPhoneSearch(site, status ? { status, reason } : undefined, false, "iPhone", true);
  expect(offer("carscoza", "unavailable", "unavailable")).toBe(true);
  expect(offer("carscoza", "unavailable", "busy")).toBe(false);
  for (const status of ["ok", "disabled", "pending", undefined]) expect(offer("carscoza", status)).toBe(false);
  for (const site of ["webuycars", "autotrader"]) expect(offer(site, "unavailable")).toBe(false);
});
