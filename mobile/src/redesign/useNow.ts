import { useEffect, useState } from "react";

/** The current time, refreshed every minute, so times ("2h ago", "In the live feed until") stay right while a screen is open. */
export function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
