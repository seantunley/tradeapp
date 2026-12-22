/** Admin queue photos (#1459): the whole-queue reads send none, so a row asks for its own once it is on screen. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform, Text } from "react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { CoverPicture } from "@/src/redesign/give/CoverPicture";
import { QueuePhoto } from "@/src/features/admin-shell/QueuePhoto";

const PHOTO = "data:image/jpeg;base64,QQ==";
const mockFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));

const answer = async (path: string) => ({
  submissions: [...path.matchAll(/ids=([^&]+)/g)].map(([, id]) => ({ id, thumbnail: PHOTO + id })) });
const car = (id: string, extra = {}) => ({ id, updated_at: "1", front_photo: null, thumbnail_pending: true, ...extra });
const Row = ({ car: value }: { car: ReturnType<typeof car> }) =>
  <QueuePhoto car={value}>{(uri) => <Text testID={value.id}>{uri ?? "none"}</Text>}</QueuePhoto>;
const shown = (id: string) => screen.getByTestId(id).props.children;

beforeEach(() => { mockFetch.mockReset(); mockFetch.mockImplementation(answer); bumpAuthGeneration(); });
const os = Platform.OS;
afterEach(() => { Platform.OS = os; delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver; });

test("drawn rows ask together, a row with its photo never asks, and a refresh keeps what was loaded", async () => {
  const rows = (tag: string) => <>
    {["a", "b"].map((id) => <Row key={id} car={car(id, { reference: tag })} />)}
    <Row car={car("c", { front_photo: PHOTO, thumbnail_pending: undefined })} />
  </>;
  const view = await render(rows("one"));
  await act(async () => {});
  expect(mockFetch.mock.calls).toEqual([["/api/admin/submissions/photos?ids=a&ids=b"]]);
  expect([shown("a"), shown("b"), shown("c")]).toEqual([PHOTO + "a", PHOTO + "b", PHOTO]);
  await view.rerender(rows("two")); // new row objects, as after a poll that found a change
  expect([shown("a"), shown("b")]).toEqual([PHOTO + "a", PHOTO + "b"]);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await view.rerender(<Row car={car("a", { updated_at: "2" })} />); // the car changed: its photo may have too
  await act(async () => {});
  expect(mockFetch).toHaveBeenLastCalledWith("/api/admin/submissions/photos?ids=a");
});

test("on the web a row off screen asks for nothing", async () => {
  Platform.OS = "web";
  const seen: ((on: boolean) => void)[] = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    constructor(call: (entries: { isIntersecting: boolean }[]) => void) { seen.push((on) => call([{ isIntersecting: on }])); }
    observe() {}
    disconnect() {}
  };
  await render(<><Row car={car("d")} /><Row car={car("e")} /></>);
  await act(async () => {});
  expect(mockFetch).not.toHaveBeenCalled();
  await act(async () => { seen[1](true); });
  expect(mockFetch.mock.calls).toEqual([["/api/admin/submissions/photos?ids=e"]]);
  expect([shown("d"), shown("e")]).toEqual(["none", PHOTO + "e"]);
  await act(async () => { seen[1](false); });
  expect(shown("e")).toBe(PHOTO + "e"); // scrolled away: kept, not read again
});

test("admin and dealer pictures are never asked for in one request", async () => {
  await render(<><Row car={car("f")} /><CoverPicture car={{ id: "g", thumbnail_pending: true }}>{() => null}</CoverPicture></>);
  await act(async () => {});
  expect(mockFetch.mock.calls.map(([path]) => path).sort()).toEqual([
    "/api/admin/submissions/photos?ids=f", "/api/cover/thumbnails?ids=g"]);
});

test("an imported car's photo link is drawn in the admin queue and never in Give Cover", async () => {
  const link = "https://photos.example/car.jpg";
  mockFetch.mockImplementation(async (path) => ({ submissions: [...path.matchAll(/ids=([^&]+)/g)].map(([, id]) =>
    ({ id, thumbnail: id === "plain" ? "http://photos.example/car.jpg" : link })) }));
  await render(<>
    <Row car={car("imported")} /><Row car={car("plain")} />
    <CoverPicture car={{ id: "give", thumbnail_pending: true }}>{(uri) => <Text testID="give">{uri ?? "none"}</Text>}</CoverPicture>
  </>);
  await act(async () => {});
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect([shown("imported"), shown("plain"), shown("give")]).toEqual([link, "none", "none"]);
});
