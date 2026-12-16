/** #454: a car is in the live feed for the days its dealer chose (14 unless changed, #1063). After that, or once its deal is concluded, no cover is
 *  given or changed; the server says which with `can_place_cover` and refuses a write either way. */
export const OFF_FEED = "This car is no longer in the live feed, so covers can't be given or changed now.";

/** What the covering dealer reads about their own cover once the car takes no more covers. */
export const offFeedMine = (declined: boolean) =>
  declined
    ? "The dealer declined your price, and the car is no longer in the live feed, so it can't change now."
    : "The car is no longer in the live feed, so your cover can't change now. It stands until the dealer records the outcome.";

/** A declined cover while the car still takes covers. */
export const DECLINED_CAN_REPRICE = "The dealer declined this price. You can give another while the car is in the live feed.";
