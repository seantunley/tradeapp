/**
 * The ⓘ explanations for the terms a dealer has to understand to read a car (#726). Static text, shown by `InfoTip`: no
 * request, no state. Each reads from the rule the code follows, so the feed days come from `carStatus`, and a figure
 * that is an estimate keeps its own explanation (`estimateLine`, #704).
 */
import { estimateLine } from "@/src/features/vehicle/tuAnswer";
import { FEED_DAYS, MAX_FEED_DAYS } from "./carStatus";

/** What `InfoTip` takes: the button's label, the explanation (also its accessibility hint) and a test id. */
export type TermTip = { label: string; text: string; testID: string };

const tip = (testID: string, label: string, text: string): TermTip => ({ testID, label, text });

export const TRADE_TIP = tip("tip-trade", "About trade value",
  "TransUnion's trade value: roughly what a dealer would pay for this car. It is accepted as the valuation when the car is submitted, and TradeApp gives no valuation of its own.");

export const RETAIL_TIP = tip("tip-retail", "About retail value",
  "TransUnion's retail value: roughly what a dealer would ask a customer for this car. It is a reference beside the trade value.");

export const VALUATION_TIP = tip("tip-valuation", "About the recorded value",
  "The value recorded on this car: TransUnion's trade value, accepted when the car was submitted. TradeApp gives no valuation of its own. "
  + "An older car may show an offer recorded before that.");

export const MATCH_TIP = tip("tip-match", "About match",
  "Which live adverts count in the figures. Exact match: the same trim, with the fuel and gearbox stated and nothing that differs. "
  + "Same trim, not confirmed: adds adverts of this trim that don't state their fuel or gearbox. "
  + "Similar trims: adds other trims of this model with the same engine, fuel and gearbox, for comparison.");

export const COVERS_TIP = tip("tip-covers", "About covers",
  "A cover is a price another dealer has given for this car. Covers have no timer: each stays open until the owner records the outcome, and any one of them can be accepted, not only the highest.");

export const FEED_TIP = tip("tip-feed", "About the days open for covers",
  `The dealer who loads a car chooses how many days it is open for covers: 7, ${FEED_DAYS} or 21, or any number from 1 to ${MAX_FEED_DAYS} (${FEED_DAYS} unless changed). `
  + "Sending it again after an edit starts the days again. After they end the car closes for covers and takes no new ones, but covers already given stay open until the outcome is recorded.");

/** Trade or retail value's ⓘ: an estimate is not TransUnion's value, so it gets the estimate's own explanation. */
export const valueTip = (what: "trade" | "retail", estimate = false, answered = true): TermTip =>
  estimate ? tip(`tip-${what}`, "About this estimate", estimateLine(answered)) : what === "trade" ? TRADE_TIP : RETAIL_TIP;
