/** Only scroll offsets, bounded and memory-only; no row, filter, VIN or modal state.
 * Clearing the auth generation or permission signal invalidates old callback tickets.
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView } from "react-native";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { subscribeListInvalidation } from "./listInvalidation";

type Ticket = { scope: string; key: string; epoch: number };
export class ScopePositions {
  private scope: string | undefined;
  private epoch = 0;
  private entries = new Map<string, number>();
  clear() { this.epoch++; this.entries.clear(); this.scope = undefined; }
  begin(scope: string, key: string): Ticket {
    if (scope !== this.scope) { this.clear(); this.scope = scope; }
    return { scope, key, epoch: this.epoch };
  }
  valid(t: Ticket) { return t.scope === this.scope && t.epoch === this.epoch; }
  get(t: Ticket) { return this.valid(t) ? this.entries.get(t.key) ?? 0 : 0; }
  set(t: Ticket, y: number) {
    if (!this.valid(t) || !Number.isFinite(y)) return;
    this.entries.delete(t.key);
    this.entries.set(t.key, Math.max(0, y));
    while (this.entries.size > 12) this.entries.delete(this.entries.keys().next().value!);
  }
}
const positions = new ScopePositions();
subscribeAuthGeneration(() => positions.clear());
subscribeListInvalidation((mode) => { if (mode === "clear") positions.clear(); });

export function useScopedScroll(scope: string | undefined, key: string | undefined, ready: boolean) {
  const ref = useRef<ScrollView>(null);
  const ticket = useRef<Ticket | null>(null);
  const pending = useRef(false);
  const dimensions = useRef({ viewport: 0, content: 0 });
  const restore = useCallback(() => {
    const t = ticket.current;
    const { viewport, content } = dimensions.current;
    if (!ready || !pending.current || !t || !positions.valid(t) || viewport <= 0 || content <= 0 || !ref.current) return;
    pending.current = false;
    ref.current.scrollTo({ y: Math.min(positions.get(t), Math.max(0, content - viewport)), animated: false });
  }, [ready]);
  useLayoutEffect(() => {
    ticket.current = scope && key ? positions.begin(scope, key) : null;
    pending.current = !!ticket.current;
    // Existing mounted table/page may retain its native viewport after a scope change.
    if (ticket.current && !positions.get(ticket.current)) ref.current?.scrollTo({ y: 0, animated: false });
    return () => { ticket.current = null; pending.current = false; };
  }, [scope, key]);
  useLayoutEffect(restore, [restore, scope, key]);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    dimensions.current.viewport = event.nativeEvent.layout.height;
    restore();
  }, [restore]);
  const onContentSizeChange = useCallback((_w: number, h: number) => {
    dimensions.current.content = h;
    restore();
  }, [restore]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const t = ticket.current;
    if (ready && t && !pending.current) positions.set(t, event.nativeEvent.contentOffset.y);
  }, [ready]);
  const onScrollBeginDrag = useCallback(() => { pending.current = false; }, []);
  return { ref, ...(scope && key ? { onLayout, onContentSizeChange, onScroll, onScrollBeginDrag, scrollEventThrottle: 64 } : {}) };
}
