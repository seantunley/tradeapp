import { describe, expect, it } from "@jest/globals";
import { duplicatePhoto, photoCheckResult } from "../src/features/submit/standardPhotoChecks";
describe("shared standard photo checks", () => {
  it("flags exact duplicates across slots but not the same slot or empty photos", () => {
    expect(duplicatePhoto({ front: "same" }, "rear", "same")).toBe(true);
    expect(duplicatePhoto({ front: "same" }, "front", "same")).toBe(false);
    expect(duplicatePhoto({ front: "" }, "rear", "")).toBe(false);
  });
  it("shapes provider responses into advisory messages", () => {
    expect(photoCheckResult("photo", { status: "ok", issues: [] }).status).toBe("ok");
    expect(photoCheckResult("photo", { status: "retake", issues: ["wrong_view"] }).status).toBe("retake");
    expect(photoCheckResult("photo", { status: "uncertain", issues: [] }).status).toBe("uncertain");
    expect(photoCheckResult("photo", { status: "retake", issues: ["arbitrary text"] }).status).toBe("unavailable");
    expect(photoCheckResult("photo", null).status).toBe("unavailable");
  });
});
