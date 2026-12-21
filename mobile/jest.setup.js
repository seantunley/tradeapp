// Native modules have no implementation under Jest: use the mocks the libraries ship.
const { jest } = require("@jest/globals");
jest.mock("react-native-keyboard-controller", () => require("react-native-keyboard-controller/jest"));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-worklets", () => require("react-native-worklets/lib/module/mock"));
jest.mock("react-native-reanimated", () => require("react-native-reanimated/mock"));
// ES module only: Jest cannot load it, and any screen that imports expo-router reaches it.
jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent }));
jest.mock("expo-audio", () => ({
  useAudioPlayer: () => ({ isLoaded: true, seekTo: jest.fn(async () => {}), play: jest.fn() }),
}));
jest.mock("expo-video", () => {
  const { View } = require("react-native");
  const player = { play: jest.fn(), pause: jest.fn(), loop: false, muted: true, addListener: () => ({ remove: jest.fn() }) };
  return { useVideoPlayer: (_src, setup) => { if (setup) setup(player); return player; }, VideoView: View, useEvent: () => ({}) };
});
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
