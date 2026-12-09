import { beforeEach, expect, jest, test } from "@jest/globals";
import { adminVehicleRequests, mergeAdminVehicle } from "@/src/features/admin-dashboard/hooks/adminVehicleRequests";

const mockFetch = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
beforeEach(() => { mockFetch.mockReset(); });

test("core vehicle opens without waiting for media or VIN", async () => {
  let finishMedia: (v: any) => void = () => {};
  let finishVin: (v: any) => void = () => {};
  mockFetch.mockImplementation((path: string) => path.endsWith("?light=1")
    ? Promise.resolve({ submission: { id: "car", reference: "TA-1" } })
    : path.endsWith("/media") ? new Promise((r) => { finishMedia = r; })
      : new Promise((r) => { finishVin = r; }));
  const r = adminVehicleRequests("car");
  const core = r.record(), media = r.media(), vin = r.vin();
  expect(await core).toMatchObject({ id: "car" });
  finishMedia({ media: { photos: { front: "photo" } } });
  finishVin({ matches: [{ id: "old" }] });
  expect(await media).toEqual({ photos: { front: "photo" } });
  expect(await vin).toEqual([{ id: "old" }]);
});

test("optional failures do not fail the core record", async () => {
  mockFetch.mockImplementation((path: string) => path.endsWith("?light=1")
    ? Promise.resolve({ submission: { id: "car" } }) : Promise.reject(new Error("offline")));
  const r = adminVehicleRequests("car");
  expect(await r.record()).toMatchObject({ id: "car" });
  expect(await r.media()).toBeNull();
  expect(await r.vin()).toEqual([]);
});

test("media cannot overwrite record identity and omitted photos clear old values", () => {
  const record = { id: "car", reference: "TA-1", photos: { front: "old" } } as any;
  const merged = mergeAdminVehicle(record, { id: "other", reference: "bad" });
  expect(merged.id).toBe("car");
  expect(merged.reference).toBe("TA-1");
  expect(merged.photos).toBeUndefined();
});
