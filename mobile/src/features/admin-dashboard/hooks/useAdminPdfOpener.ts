import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "@/src/components/feedback/toast";
import { openAuthedPdfWeb } from "@/src/utils/authedPdf";

/** Opening a car's PDFs from the admin cockpit (#469, #487): one open at a time per card (each card has its own), and an open belongs to the car shown
 *  when it began. Each car shown is a new visit (A → B → A is three), counted before paint; showing another car, or
 *  leaving the screen, aborts the pending open and closes its tab. A blocked tab is explained; a failure is told, a
 *  stale one never. `open` must be called in the click itself (the tab is reserved before anything is awaited). */
export function useAdminPdfOpener(carId: string | null | undefined) {
  const [opening, setOpening] = useState<string | null>(null);
  const busy = useRef(false);
  const visit = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    visit.current += 1;
    pending.current?.abort();
  }, [carId]);
  useEffect(() => {
    mounted.current = true;  // set on every mount, so a remount (StrictMode replays effects) is live again
    return () => {
      mounted.current = false;
      pending.current?.abort();
    };
  }, []);
  const open = (key: string, path: string, failTitle: string) => {
    if (busy.current) return;  // a second tap while one is opening
    busy.current = true;
    const mine = visit.current;
    const isCurrent = () => mounted.current && visit.current === mine;
    const ctrl = new AbortController();
    pending.current = ctrl;
    setOpening(key);
    openAuthedPdfWeb(path, { isCurrent, signal: ctrl.signal })
      .then((how) => {
        if (how === "blocked") {
          toast.info("Your browser blocked the new tab", "Allow pop-ups for this site, then open the report again.");
        }
      })
      .catch((e) => {
        if (isCurrent()) toast.error(failTitle, e);
      })
      .finally(() => {
        if (pending.current === ctrl) pending.current = null;
        busy.current = false;
        if (mounted.current) setOpening(null);
      });
  };
  return { opening, open };
}
