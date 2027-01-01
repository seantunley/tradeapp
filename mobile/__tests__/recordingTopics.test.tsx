import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { Blob as TestBlob } from "node:buffer";
import { fireEvent, render } from "@testing-library/react-native";
import React from "react";
import { MAX_MARKS, readRecording, recordingTopics } from "@/src/features/submit/recordingTopics";
import { RecordingTimeline } from "@/src/redesign/vehicle/RecordingTimeline";

const original = Object.getOwnPropertyDescriptor(globalThis, "Blob")!;
beforeEach(() => { Object.defineProperty(globalThis, "Blob", { configurable: true, value: TestBlob }); });
afterEach(() => { Object.defineProperty(globalThis, "Blob", original); });

it("returns unchanged audio and a sorted, bounded, deduplicated index, including the 15-minute boundary", async () => {
  const file = new Blob(["private audio"], { type: "audio/webm" });
  const topics = recordingTopics();
  topics.note("keys ", 900);
  topics.note("hood ", 4);
  topics.note("bonnet ", 7);
  const framed = topics.wrap(file);
  expect(Array.from(new Uint8Array(await framed.slice(0, 8).arrayBuffer()))).toEqual([0, 2, 0, 4, 0, 3, 132, 39]);
  const { audio, marks } = await readRecording(framed);
  expect(audio.type).toEqual(file.type);
  expect(await audio.text()).toEqual("private audio");
  expect(marks).toEqual([{ second: 4, topic: 0 }, { second: 900, topic: 39 }]);
  const long = recordingTopics();
  for (let i = 0; i < 900; i++) long.note("boot ", i);
  expect((await readRecording(long.wrap(file))).marks).toHaveLength(MAX_MARKS);
  expect(recordingTopics().wrap(file)).toBe(file);
  expect(await readRecording(file)).toEqual({ audio: file, marks: [] });
});

it("searches by part alias and seeks only the open player", async () => {
  const audio = { currentTime: 0, play: jest.fn(async () => {}) };
  const player = { current: audio as unknown as HTMLAudioElement };
  const marks = [{ topic: 0, second: 5 }, { topic: 2, second: 110 }];
  const view = await render(<RecordingTimeline marks={marks} player={player} />);
  const search = view.getByLabelText("Search recording topics");
  await fireEvent.changeText(search, "emblem");
  expect(view.queryByText("0:05 · Bonnet")).toBeNull();
  await fireEvent.press(view.getByLabelText("Play Badge at 1:50"));
  expect(audio.currentTime).toBe(110);
  expect(audio.play).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(search, "unknown");
  expect(view.getByText("No matching bookmarks in this recording.")).toBeTruthy();
});
