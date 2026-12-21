import type { SessionInfo } from "./keeperRules";

// A one-time hand-off from a verified startup response to the session keeper.
// Never persist or share a user's profile. The request time, not the arrival
// time, anchors the remaining window even if the network or UI was slow.
export type StartClock = { info: SessionInfo; asked: number };
let pending: (StartClock & { generation: number }) | undefined;

export function offerClock(start: StartClock | undefined, generation: number) {
  pending = start && { ...start, generation };
}

export function takeClock(uid: string, generation: number, idle: number, warn: number) {
  const offer = pending;
  pending = undefined;
  if (!offer || offer.generation !== generation || offer.asked > Date.now()) return;
  const info = offer.info;
  if (info?.user_id !== uid || typeof info.family !== "string" || !info.family ||
      info.idle_seconds !== idle || info.warn_seconds !== warn ||
      !Number.isFinite(info.server_time) || !Number.isFinite(info.expires_at) ||
      info.expires_at - info.server_time > idle) return;
  return offer;
}
