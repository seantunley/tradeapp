import { useEffect, useState } from "react";

/** The current time, refreshed every minute, so countdowns ("Expires in 1d 16h") stay right while a screen is open. */
export function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
