/** Private, approximate navigation aids. Never treated as inspection findings.
 * IDs are positions on the wire. Only append here and update TOPICS on the server.
 * Dealer words are matched locally. Only topic IDs and whole seconds leave this module. */
const topics = [
  ["Bonnet", "bonnet hood enjinkap"],
  ["Boot", "boot trunk tailgate kattebak"],
  ["Badge", "badge badges emblem emblems logo"],
  ["Bumper", "bumper bumpers buffer buffers"],
  ["Windscreen", "windscreen windshield voorruit"],
  ["Glass", "glass window windows venster vensters"],
  ["Roof", "roof sunroof dak"],
  ["Fender", "fender fenders wing wings quarter modderskerm"],
  ["Door", "door doors deur deure"],
  ["Lights", "light lights headlight headlights taillight taillights headlamp headlamps lamp lamps koplig kopligte"],
  ["Mirrors", "mirror mirrors spieël spieëls"],
  ["Seats", "seat seats upholstery sitplek sitplekke"],
  ["Trim", "trim lining console glovebox headlining"],
  ["Carpets", "carpet carpets mats matte"],
  ["Dashboard", "dashboard dash instrument"],
  ["Steering", "steering stuurwiel"],
  ["Infotainment", "infotainment radio bluetooth speakers"],
  ["Tyres", "tyre tyres tire tires tread sidewall puncture bande"],
  ["Rims", "rim rims alloy alloys mags"],
  ["Brakes", "brake brakes handbrake discs pads remme"],
  ["Engine", "engine motor enjin turbo oil"],
  ["Gearbox", "gearbox transmission gears clutch ratkas koppelaar"],
  ["Suspension", "suspension shocks bushes bushings skokbrekers"],
  ["Drivetrain", "drivetrain differential diff driveshaft"],
  ["Electrical", "electrical electronics battery alternator wiring elektries"],
  ["Air conditioning", "aircon conditioning compressor lugversorging"],
  ["Exhaust", "exhaust uitlaat"],
  ["Service", "service services servicing maintenance diens"],
  ["Detailing", "detailing valet cleaning polish polishing buff buffing"],
  ["Paint", "paint paintwork respray resprayed repaint repainted spray verf"],
  ["Dents", "dent dents dented duik duike"],
  ["Scratches", "scratch scratches scratched scuff scuffs scrape skrape"],
  ["Cracks", "crack cracked cracks chip chips chipped gekraak"],
  ["Rust", "rust corrosion roes"],
  ["Leaks", "leak leaks leaking lek"],
  ["Replacement", "replace replaced replacing replacement vervang"],
  ["Missing parts", "missing absent ontbreek"],
  ["Repair costs", "cost costs price quote recon rand rands prys koste"],
  ["Mileage", "mileage kilometres kilometers odometer kilos kilometerstand"],
  ["Keys", "key keys remote sleutel sleutels"],
] as const;
export const MAX_MARKS = 64;
const MAX_SECONDS = 900;
const INDEXED = "audio/vnd.tradeapp.recording-v1";
const containers = ["audio/webm", "audio/mp4", "audio/ogg"];
const words = new Map<string, number>();
topics.forEach(([, aliases], id) => aliases.split(" ").forEach(word => words.set(word, id)));

export type Bookmark = { second: number; topic: number };
export const topicName = (point: Bookmark) => topics[point.topic][0];
export function matchesTopic(point: Bookmark, search: string) {
  const [name, aliases] = topics[point.topic];
  return (name.toLowerCase() + " " + aliases).includes(search.trim().toLowerCase());
}

export function recordingTopics() {
  const marks: Bookmark[] = [];
  let pending = "", pendingTime = 0;
  function remember(word: string, second: number) {
    const topic = words.get(word);
    if (topic === undefined || marks.length === MAX_MARKS) return;
    if (!marks.some(m => m.topic === topic && Math.abs(m.second - second) < 6))
      marks.push({ topic, second });
  }
  function flush() {
    if (pending) remember(pending, pendingTime);
    pending = "";
  }
  return {
    note(delta: string, elapsed: number) {
      if (marks.length === MAX_MARKS || !Number.isFinite(elapsed)) return;
      // Streaming deltas may split a word. Retain at most one unfinished token.
      const second = Math.max(0, Math.min(MAX_SECONDS, Math.floor(elapsed)));
      if (Math.abs(second - pendingTime) > 2) flush();
      for (const char of delta.toLowerCase()) {
        if (!/[a-zà-ÿ]/.test(char)) flush();
        else if (pending.length < 24) {
          if (!pending) pendingTime = second;
          pending += char;
        }
      }
    },
    flush,
    wrap(file: Blob) {
      flush();
      if (!marks.length) return file;
      marks.sort((a, b) => a.second - b.second || a.topic - b.topic);
      const header = new Uint8Array(2 + 3 * marks.length);
      header.set([containers.indexOf(file.type), marks.length]);
      marks.forEach(({ second, topic }, i) => header.set([second >> 8, second & 255, topic], 2 + 3 * i));
      return new Blob([header, file], { type: INDEXED });
    },
  };
}

/** Read just the optional, bounded header. Keep the original audio as a Blob. */
export async function readRecording(file: Blob) {
  const marks: Bookmark[] = [];
  if (file.type !== INDEXED) return { audio: file, marks };
  const header = new Uint8Array(await file.slice(0, 2 + MAX_MARKS * 3).arrayBuffer());
  const type = containers[header[0]];
  const start = 2 + header[1] * 3;
  if (!type || !header[1] || header[1] > MAX_MARKS || start >= file.size)
    throw new Error("Invalid recording");
  for (let i = 2; i < start; i += 3) {
    const second = header[i] * 256 + header[i + 1], topic = header[i + 2];
    if (second <= MAX_SECONDS && topics[topic]) marks.push({ second, topic });
  }
  return { audio: file.slice(start, file.size, type), marks };
}
