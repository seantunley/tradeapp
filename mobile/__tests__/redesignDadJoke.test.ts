import { describe, expect, it } from "@jest/globals";
import { DAD_JOKES, jokeOfTheDay } from "@/src/redesign/dadJokes";

/** #844: one joke a day for everyone, changing at midnight SAST (22:00 UTC). */
describe("jokeOfTheDay", () => {
  it("keeps one joke through a SAST day and changes at SAST midnight", () => {
    const morning = Date.parse("2026-12-11T06:00:00Z");      // 08:00 SAST
    const lateEvening = Date.parse("2026-12-11T21:59:00Z");  // 23:59 SAST
    const midnight = Date.parse("2026-12-11T22:00:00Z");     // 00:00 SAST, 12 Dec
    expect(jokeOfTheDay(lateEvening)).toEqual(jokeOfTheDay(morning));
    expect(jokeOfTheDay(midnight)).not.toEqual(jokeOfTheDay(morning));
  });

  it("goes through every joke before repeating, with no AI wording", () => {
    const start = Date.parse("2026-12-11T06:00:00Z");
    const days = DAD_JOKES.map((_, i) => jokeOfTheDay(start + i * 86_400_000)[0]);
    expect(new Set(days).size).toBe(DAD_JOKES.length);
    expect(JSON.stringify(DAD_JOKES)).not.toMatch(/\bAI\b|ChatGPT|generated|prompt/i);
  });
});
