/** A dealer's own list rows ask for their photos once on screen (#1459). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { ListPhoto, listPicture } from "@/src/redesign/ListPhoto";

const mockFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));

const URL = "/api/submissions/photos?ids=a";
const row = (extra = {}) => ({ id: "a", front_photo: null, thumbnail_pending: true, ...extra });
const Row = ({ car }: { car: ReturnType<typeof row> }) =>
  <ListPhoto photo={listPicture(car)}>{(uri) => <Text testID="a">{uri ?? "none"}</Text>}</ListPhoto>;
const shown = () => screen.getByTestId("a").props.children;
const answers = (thumbnail: string) => mockFetch.mockImplementation(async () => ({ submissions: [{ id: "a", thumbnail }] }));

beforeEach(() => { mockFetch.mockReset(); bumpAuthGeneration(); });

test("an imported car's photo link is drawn in a dealer's own list", async () => {
  answers("https://photos.example/a.jpg");
  await render(<Row car={row()} />);
  await act(async () => {});
  expect(mockFetch.mock.calls).toEqual([[URL]]);
  expect(shown()).toBe("https://photos.example/a.jpg");
});

test.each([["unchanged", { updated_at: "1" }], ["missing", {}]])(
  "a list photo made again replaces the old one with updated_at %s", async (_, stamp) => {
    const [before, after] = ["data:image/jpeg;base64,QQ==", "data:image/jpeg;base64,Qg=="];
    answers(before);
    const view = await render(<Row car={row(stamp)} />);
    await act(async () => {});
    expect(shown()).toBe(before);
    answers(after);
    await view.rerender(<Row car={row(stamp)} />); // a fresh row of the same car, its photo as it was
    await act(async () => {});
    expect(shown()).toBe(before);
    expect(mockFetch).toHaveBeenCalledTimes(1); // nothing is read again
    await view.rerender(<Row car={row({ ...stamp, thumbnail_rev: "new" })} />);
    await act(async () => {});
    expect(shown()).toBe(after);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
