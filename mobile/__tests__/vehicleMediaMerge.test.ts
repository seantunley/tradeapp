/** #513: the photos fetched after a car opens are kept when the record reloads light. */
import { describe, expect, it } from "@jest/globals";

import { keepMedia, MEDIA_KEYS } from "@/src/features/vehicle/hooks/useVehicleData";

describe("keepMedia", () => {
  it("keeps only the media fields that are present", () => {
    const sub = { id: "s1", reference: "TA-1", photos: { front: "x" }, submitter_profile_pic: "p" };
    expect(keepMedia(sub)).toEqual({ photos: { front: "x" }, submitter_profile_pic: "p" });
    expect(keepMedia(null)).toEqual({});
  });

  it("a light reload keeps the photos already there", () => {
    const prev = { id: "s1", reference: "TA-1", photos: { front: "x" }, license_disk_photo: "d" };
    const light = { id: "s1", reference: "TA-1", status: "priced" };
    expect({ ...keepMedia(prev), ...light }).toEqual({ ...light, photos: { front: "x" }, license_disk_photo: "d" });
    expect(MEDIA_KEYS).toContain("photos");
  });
});
