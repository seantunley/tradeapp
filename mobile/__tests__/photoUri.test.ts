/** #546: a car's photos come as links to their display copies on the API's host; every screen reads a slot through
 *  resolvePhoto, which makes those links absolute and leaves data URLs and older https links as they are. */
import { describe, expect, it } from "@jest/globals";

process.env.EXPO_PUBLIC_BACKEND_URL = "https://api.example.com/";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { photoUri, resolvePhoto } = require("@/src/utils/vehicle-detail");

describe("photo links", () => {
  it("are made absolute on the API's host; anything else is kept", () => {
    const link = "/api/submissions/s1/photos/abc123?access_token=t";
    expect(resolvePhoto({ front: link }, "front")).toBe(`https://api.example.com${link}`);
    expect(resolvePhoto({ front_quarter: "data:image/webp;base64,AA" }, "front", "front_quarter")).toBe("data:image/webp;base64,AA");
    expect(photoUri("https://res.cloudinary.com/x/image/upload/a.jpg")).toBe("https://res.cloudinary.com/x/image/upload/a.jpg");
    expect(photoUri(null)).toBe("");
    expect(resolvePhoto(undefined, "front")).toBe("");
  });
});
