/**
 * Keeps the car being read where it is when a live update adds or removes cars above it (#1520, #1673). Safari, which the
 * installed app runs in on an iPhone, moves the list instead. Native lists do this themselves (`maintainVisibleContentPosition`).
 */
import React from "react";
import { Platform } from "react-native";

/**
 * How tall each row is, by car. The list leaves room for the cars it doesn't draw. By itself it only guesses at that once
 * others came in above, and every wrong guess moves the cars on screen.
 */
export class RowHeights {
  private known = new Map<string, number>();
  private rows: { length: number; offset: number; index: number }[] = [];
  private of: unknown = null;

  set(id: string, height: number) {
    if (this.known.get(id) === height) return;
    this.known.set(id, height);
    this.of = null;
  }

  /** `getItemLayout` for a list of one section: its heading, a row for each car, its footer. */
  at = (sections: ArrayLike<{ data: readonly { id: string }[] }> | null | undefined, index: number) => {
    const data = sections?.[0]?.data ?? [];
    if (this.of !== data) {
      const seen = data.flatMap(({ id }) => this.known.get(id) ?? []);
      const usual = seen.length ? seen.reduce((a, b) => a + b, 0) / seen.length : 570; // a card's
      let offset = this.known.get("head") ?? 0;
      this.rows = [this.known.get("tools") ?? 0, ...data.map(({ id }) => this.known.get(id) ?? usual), this.known.get("foot") ?? 0]
        .map((length, i) => { const row = { length, offset, index: i }; offset += length; return row; });
      this.of = data;
    }
    return this.rows[index] ?? { length: 0, offset: 0, index };
  };
}

type Props = {
  /** The cars on screen, in order. */
  ids: string[];
  /** What the dealer is looking at (tab, filters, order). Another list starts again instead. */
  list: string;
  scroller: () => HTMLElement | null | undefined;
  children: React.ReactNode;
};
type Car = { id: string; top: number; height: number };
type Seen = Car[];

/** The cars around it are drawn and measured a few at a time, and each can move it. It is held until it has stood still
 * for `STILL` frames, `LONGEST` at most (about three seconds). */
const STILL = 20;
const LONGEST = 180;

/** Under the search and tools, which stay in view: the first car with more than its edge showing. */
const READING = 150;

export class KeepPlace extends React.Component<Props> {
  frame = 0;
  /** The car being held while the ones around it are drawn. `at`: where the list was put for it. */
  held: (Car & { at: number }) | null = null;

  cards(box: HTMLElement) {
    return [...box.querySelectorAll<HTMLElement>("[data-car]")];
  }

  getSnapshotBeforeUpdate(was: Props): Seen | null {
    if (Platform.OS !== "web" || was.list !== this.props.list || was.ids === this.props.ids) return null;
    const box = this.props.scroller();
    if (!box?.querySelectorAll) return null;
    const line = box.getBoundingClientRect().top + READING;
    const seen = this.cards(box).flatMap(card => {
      const { top, bottom, height } = card.getBoundingClientRect();
      return bottom > line ? [{ id: card.dataset.car!, top, height }] : [];
    });
    // A second update can come before the last one has settled: where the car belongs is still what that one said.
    return this.held && Math.abs(box.scrollTop - this.held.at) <= 1 ? [this.held, ...seen] : seen;
  }

  componentDidUpdate(was: Props, _: unknown, seen: Seen | null) {
    const box = seen && this.props.scroller();
    if (!box) return;
    const { ids } = this.props;
    const car = seen.find(({ id }) => ids.includes(id)); // the car being read, or the next one that is still there
    if (!car) return;
    /** How far it is from its place, or null while it isn't drawn. */
    const off = () => {
      const card = this.cards(box).find(el => el.dataset.car === car.id);
      return card ? card.getBoundingClientRect().top - car.top : null;
    };
    cancelAnimationFrame(this.frame);
    // Too many cars came in above for it to be drawn: go to about where it is, and it is drawn there.
    box.scrollTop += off() ?? (ids.indexOf(car.id) - was.ids.indexOf(car.id)) * car.height;
    const held = this.held = { id: car.id, top: car.top, height: car.height, at: box.scrollTop };
    let still = 0, left = LONGEST;
    const again = () => {
      this.held = null;
      if (Math.abs(box.scrollTop - held.at) > 1) return; // the dealer is scrolling
      const by = off();
      still = by !== null && Math.abs(by) < 1 ? still + 1 : 0;
      if (by) box.scrollTop += by;
      held.at = box.scrollTop;
      if (still === STILL || !--left) return;
      this.held = held;
      this.frame = requestAnimationFrame(again);
    };
    this.frame = requestAnimationFrame(again);
  }

  componentWillUnmount() { cancelAnimationFrame(this.frame); }

  render() { return this.props.children; }
}
