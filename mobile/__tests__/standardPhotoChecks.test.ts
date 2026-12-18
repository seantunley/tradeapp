import { describe, expect, it } from "@jest/globals";
import { duplicatePhoto, photoCheckResult, mayStagePhoto } from "../src/features/submit/standardPhotoChecks";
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

it("blocks a definite non-vehicle result even with other warnings, but keeps uncertainty advisory", () => {
  const invalid = photoCheckResult("photo", { status: "retake", issues: ["wrong_view", "not_vehicle"] });
  expect(invalid.status).toBe("rejected");
  expect(invalid.message).toContain("no vehicle");
  expect(mayStagePhoto(invalid)).toBe(false);
  expect(mayStagePhoto({ uri: "photo", status: "checking", message: "" })).toBe(false);
  expect(mayStagePhoto({ uri: "photo", status: "duplicate", message: "" })).toBe(false);
  expect(mayStagePhoto(photoCheckResult("photo", { status: "retake", issues: ["wrong_view"] }))).toBe(true);
  expect(mayStagePhoto(photoCheckResult("photo", { status: "uncertain", issues: [] }))).toBe(true);
  expect(mayStagePhoto(photoCheckResult("photo", null))).toBe(true);
});
