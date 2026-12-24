/** Lists that come without photos ask the read that may answer for that car (#1444). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, renderHook, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { useFeedDeadlines } from "@/src/redesign/give/feedDeadlines";
import { ListPhoto, listPicture } from "@/src/redesign/ListPhoto";
import { useDeskFeed } from "@/src/redesign/trading-desk/useDeskFeed";

const PHOTO = "data:image/jpeg;base64,QQ==";
const mockFetch = jest.fn<(path: string) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});

const photosAsked = () => mockFetch.mock.calls.map(([path]) => path).filter(path => path.includes("ids="));
const Rows = ({ cars }: { cars: any[] }) => <>{cars.map(car =>
  <ListPhoto key={car.id} photo={listPicture(car)}>{uri => <Text testID={car.id}>{uri ?? "none"}</Text>}</ListPhoto>)}</>;

beforeEach(() => {
  bumpAuthGeneration();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async path => path.includes("ids=")
    ? { submissions: [{ id: "a", thumbnail: PHOTO }] }
    : { submissions: [{ id: "a", thumbnail: null, thumbnail_pending: true, thumbnail_rev: "1", my_cover: { id: "c", price_zar: 1 } }], next: null });
});

test.each<["receiving" | "giving", string]>([["receiving", "/api/submissions/photos"], ["giving", "/api/cover/thumbnails"]])(
  "the trading desk's %s list draws first and asks for its photos from %s", async (pane, path) => {
    const { result } = await renderHook(() => useDeskFeed(pane, true));
    await act(async () => {});
    expect(mockFetch.mock.calls).toEqual([[`/api/trading-desk/${pane}?limit=40&pictures=0`]]);
    await render(<Rows cars={result.current.rows} />);
    await act(async () => {});
    expect(photosAsked()).toEqual([path + "?ids=a"]);
    expect(screen.getByTestId("a").props.children).toBe(PHOTO);
  });

test.each([true, false])("cover deadlines ask for photos of cars this dealer covered (desk %s)", async desk => {
  const { result } = await renderHook(() => useFeedDeadlines(desk, "all", 0));
  await act(async () => {});
  await render(<Rows cars={result.current.rows.map(row => row.car)} />);
  await act(async () => {});
  expect(photosAsked()).toEqual(["/api/cover/given/photos?ids=a"]);
});

test("an older server's rows keep the photo they came with", async () => {
  mockFetch.mockImplementation(async () => ({ submissions: [{ id: "a", thumbnail: PHOTO }], next: null }));
  const { result } = await renderHook(() => useDeskFeed("giving", true));
  await act(async () => {});
  await render(<Rows cars={result.current.rows} />);
  expect(screen.getByTestId("a").props.children).toBe(PHOTO);
  expect(photosAsked()).toEqual([]);
});
