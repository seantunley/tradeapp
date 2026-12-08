/**
 * Get cover's link into the Submit form: the registration and VIN typed in, or the disc the phone scanned, taken
 * from the link in one atomic step (#238) and applied once (#239). A scan link binds the car to the dealership it was
 * sent for. The binding is for that one car only (#239 re-review): it ends when the car is sent, a draft is
 * opened, a new car comes in from Get cover, or the form is reset (the caller clears it). A disc that arrives after the form was
 * replaced is not filled in.
 */
import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

type Vm = Pick<SubmitVehicleVM, "applyLicenseDiskParsed" | "setLicenseDisk" | "setManualLicenseNumber" | "setVin" | "formEpoch" | "submittedModalOpen">;

/** `setLinked` receives the dealership the car is for (null once the binding ends). The state lives with the caller,
 * whose submit hook needs it before this one runs. */
export function useScanLink(vm: Vm, setLinked: (id: string | null) => void) {
  const { link, reg, vin, draft } = useLocalSearchParams<{ link?: string; reg?: string; vin?: string; draft?: string }>();

  const typed = `${reg ?? ""}|${vin ?? ""}`;
  const sent = !!vm.submittedModalOpen;
  // `car` counts the cars this form has been given: a take answered for an older one is not applied.
  const [seen, setSeen] = useState({ typed: "|", sent: false, draft: undefined as string | undefined, link: undefined as string | undefined, car: 0 });
  if (typed !== seen.typed || sent !== seen.sent || draft !== seen.draft || link !== seen.link) {
    // Another car: the one just sent, a draft opened, a registration/VIN typed in on Get cover, or a new scan link
    // (whose old binding ends now, before its own disc arrives).
    const another = typed !== seen.typed || (sent && !seen.sent) || (!!draft && draft !== seen.draft) || (!!link && link !== seen.link);
    setSeen({ typed, sent, draft, link, car: seen.car + (another ? 1 : 0) });
    if (typed !== seen.typed) {
      if (reg) vm.setManualLicenseNumber(reg.toUpperCase());
      if (vin) vm.setVin(vin); // raw: the one VIN rule judges it at step 1 (#456); never upper-cased first
    }
    if (another) setLinked(null);
  }

  // One take per link, however often the effect runs (a re-render, React's dev double-run): the request is kept
  // and its answer applied once, by a run still current, and only to the form it was asked for (the epoch).
  const taking = useRef<{ link: string; epoch: number; car: number; reply: Promise<any> } | null>(null);
  const applied = useRef<string | null>(null);
  const fill = useRef({ apply: vm.applyLicenseDiskParsed, setLicenseDisk: vm.setLicenseDisk, epoch: vm.formEpoch, car: seen.car, setLinked });
  useEffect(() => { fill.current = { apply: vm.applyLicenseDiskParsed, setLicenseDisk: vm.setLicenseDisk, epoch: vm.formEpoch, car: seen.car, setLinked }; });
  useEffect(() => {
    if (!link) return;
    if (taking.current?.link !== link) {
      taking.current = { link, epoch: fill.current.epoch.current, car: fill.current.car,
        reply: apiFetch(`/api/scan-links/${link}/take`, { method: "POST" }) };
    }
    const asked = taking.current;
    let live = true;
    asked.reply.then((r: any) => {
      if (!live || applied.current === link) return;
      applied.current = link;
      const { apply, setLicenseDisk, epoch, car, setLinked: bind } = fill.current;
      if (epoch.current !== asked.epoch || car !== asked.car) {
        toast.warning("Scanned disc not filled in", "The form was cleared or replaced while it was on its way. Send a new scan link from Get cover.");
        return;
      }
      const d = r?.disc ?? {};
      if (d.license_disk_data) setLicenseDisk(d.license_disk_data);
      apply({ raw: d.license_disk_data ?? "", licenseNumber: d.license_number, vin: d.vin, engineNo: d.engine_number,
        registerNumber: d.register_number, expiryDate: d.disc_expiry, make: d.make, model: d.model, colour: d.colour });
      bind(r?.dealership_id ?? null);
    }, (e: any) => {
      if (!live || applied.current === link) return;
      applied.current = link;
      toast.error("Couldn't fill in the scanned disc", e, "Enter the details yourself, or send a new scan link from Get cover.");
    });
    return () => { live = false; };
  }, [link]);
}
