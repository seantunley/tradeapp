import { act, fireEvent, screen } from "@testing-library/react-native";

/** Nothing has a size under Jest, so the phone's Give cover list draws its first car only. This tells it what part is on
 * screen, as a layout and a scroll do in the app, and waits for the cars there. `whole`: how long the list is. */
export async function look(from = 0, height = 3000, whole = 100000) {
  const list = screen.getByTestId("give-list");
  const layoutMeasurement = { width: 390, height };
  const contentSize = { width: 390, height: whole };
  await fireEvent(list, "layout", { nativeEvent: { layout: { x: 0, y: 0, ...layoutMeasurement } } });
  await fireEvent(list, "contentSizeChange", contentSize.width, contentSize.height);
  await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: from }, contentSize, layoutMeasurement } });
  await act(async () => { await new Promise(done => setTimeout(done, 120)); }); // it draws a few at a time
}

/** A car's room in the list before it is measured. */
export const ROOM = 570;
