/** #844: a dad joke a day in the dealer sidebar, the same for everyone, changing at midnight SAST. */
export const DAD_JOKES: readonly [string, string][] = [
  ["Why did the car get a job?", "It was tired of being a drive-by."],
  ["What do you call a car that never stops talking?", "A motor mouth."],
  ["Why don't cars ever get lonely?", "They always have a few spare parts."],
  ["What did the tyre say to the road?", "I'm tread-ing carefully."],
  ["Why was the mechanic so calm?", "He knew how to brake the tension."],
  ["What kind of car does a sheep drive?", "A Lamb-orghini."],
  ["Why did the bakkie go to therapy?", "It had too much baggage."],
  ["What do you call a dealer who tells jokes?", "A car-comedian with excellent turnover."],
  ["Why did the windscreen wiper break up?", "It felt it was always being pushed away."],
  ["What's a car's favourite meal?", "Brake-fast."],
  ["What's a car's favourite colour?", "Car-mine."],
  ["What did the traffic light say to the car?", "Don't look, I'm changing."],
  ["Why are car batteries never lonely?", "They always come with a charge."],
  ["How does a car get rid of a headache?", "It takes a parking-cetamol."],
  ["Why did the cover offer go to school?", "To raise its value."],
  ["What do you call a sleeping bull?", "A bulldozer."],
  ["Why don't skeletons fight each other?", "They don't have the guts."],
  ["I'm reading a book about anti-gravity.", "It's impossible to put down."],
  ["Why did the scarecrow win an award?", "He was outstanding in his field."],
  ["What do you call fake spaghetti?", "An impasta."],
  ["Why can't you hear a pterodactyl going to the bathroom?", "The P is silent."],
  ["I used to hate facial hair.", "But then it grew on me."],
  ["Why did the coffee file a police report?", "It got mugged."],
  ["What do you call a fish wearing a bowtie?", "Sofishticated."],
  ["Why don't eggs tell jokes?", "They'd crack each other up."],
  ["How do you organise a space party?", "You planet."],
  ["Why did the bicycle fall over?", "It was two-tyred."],
  ["What did the ocean say to the beach?", "Nothing, it just waved."],
  ["I only know 25 letters of the alphabet.", "I don't know y."],
  ["Why did the golfer bring two pairs of trousers?", "In case he got a hole in one."],
  ["What do you call a factory that makes okay products?", "A satisfactory."],
  ["Why do bees have sticky hair?", "Because they use honeycombs."],
  ["What did one wall say to the other?", "I'll meet you at the corner."],
  ["Why did the maths book look sad?", "It had too many problems."],
  ["What do you call a boomerang that doesn't come back?", "A stick."],
  ["Why did the tomato blush?", "It saw the salad dressing."],
  ["How does a penguin build its house?", "Igloos it together."],
  ["What's brown and sticky?", "A stick."],
  ["Why don't some couples go to the gym?", "Some relationships don't work out."],
  ["What do you call a lazy kangaroo?", "A pouch potato."],
  ["Why did the car apply for a loan?", "It needed a little more torque in the bank."],
  ["What's the best thing about Switzerland?", "I don't know, but the flag is a big plus."],
  ["Why was the stadium so cool?", "It was full of fans."],
  ["What do you call a pile of cats?", "A meowtain."],
  ["Why did the cookie go to the doctor?", "It felt crummy."],
  ["What did the zero say to the eight?", "Nice belt."],
  ["Why did the mechanic sleep under the car?", "He wanted to wake up oily."],
  ["How do you make a tissue dance?", "Put a little boogie in it."],
  ["What do you call a car with a cold?", "A coughvertible."],
  ["Why did the dealer bring a ladder to work?", "Prices were going up."],
];

const DAY_MS = 86_400_000;
const SAST_MS = 2 * 3_600_000;  // South Africa has no daylight saving

/** The SAST day number `at` falls on. */
export function sastDay(at: number = Date.now()): number {
  return Math.floor((at + SAST_MS) / DAY_MS);
}

/** The joke for the SAST day `at` falls on. */
export function jokeOfTheDay(at: number = Date.now()): [string, string] {
  return DAD_JOKES[sastDay(at) % DAD_JOKES.length];
}

/** Milliseconds from `at` to the next SAST midnight. */
export function untilNextSastDay(at: number = Date.now()): number {
  return (sastDay(at) + 1) * DAY_MS - SAST_MS - at;
}
