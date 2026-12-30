/**
 * The dealership's company invoice details on the redesigned Profile, for one user and acting dealership (review of
 * #228). The screen is remounted per user and acting dealership, so a switch closes the editor and starts afresh;
 * replies arriving after that are dropped, and both requests name the dealership they were made for, so a form loaded
 * for one dealership can never be saved onto another. Editing needs a fresh, successful load, and is never offered
 * while a group manager views all their dealerships (the server refuses that too).
 */
import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import type { DealershipInvoiceFields } from "@/src/features/profile/useProfile";
import { managerOnly } from "./model";

type Details = DealershipInvoiceFields & { vat_no?: string | null; province?: string | null };

const FORM_KEYS = ["address", "contact_person", "contact_email", "contact_phone", "website", "bank_name",
  "bank_account_holder", "bank_account_no", "bank_branch_code", "bank_account_type", "bank_swift", "invoice_notes"] as const;

/** `manages`: false for staff, who save only the fields that are theirs (#1613). */
export function useDetails(acting: string | null, manages = true) {
  const [dealership, setDealership] = useState<Details | null>(null);
  const [invoiceForm, setInvoiceForm] = useState<DealershipInvoiceFields>({});
  const [loaded, setLoaded] = useState<"loading" | "ok" | "failed">("loading");
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceSaving, setInvoiceSaving] = useState(false);
  const mounted = useRef(true);
  const headers = acting ? { "X-Dealership-Id": acting } : undefined; // pinned: the dealership this screen is for

  const show = (d: Details | null) => {
    setDealership(d);
    setInvoiceForm(Object.fromEntries(FORM_KEYS.map((k) => [k, d?.[k] ?? ""])));
  };

  const load = () => {
    apiFetch("/api/my-dealership", { headers }).then(
      (r: any) => { if (mounted.current) { show(r?.dealership ?? null); setLoaded(r?.dealership ? "ok" : "failed"); } },
      () => { if (mounted.current) setLoaded("failed"); },
    );
  };
  // The tab stays mounted when it is left, so coming back never loads again: a failure offers this (#1499).
  const retryDetails = () => { setLoaded("loading"); load(); };

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per mount: the screen is keyed by its scope

  const canEdit = loaded === "ok" && acting !== "all";

  const saveInvoiceDetails = async () => {
    if (!canEdit || invoiceSaving) return;
    setInvoiceSaving(true);
    const fields = manages ? invoiceForm : Object.fromEntries(Object.entries(invoiceForm).filter(([k]) => !managerOnly(k)));
    try {
      const r: any = await apiFetch("/api/my-dealership", { method: "PATCH", headers, body: JSON.stringify(fields) });
      if (!mounted.current) return;
      show(r?.dealership ?? null);
      setInvoiceOpen(false);
      toast.success("Saved", "Your company invoice details have been updated.");
    } catch (e) {
      if (mounted.current) toast.error("Couldn't save the invoice details", e);
    } finally {
      if (mounted.current) setInvoiceSaving(false);
    }
  };

  return {
    dealership, invoiceForm, setInvoiceForm, invoiceOpen, setInvoiceOpen, invoiceSaving, saveInvoiceDetails,
    invoiceLoading: loaded === "loading", canEdit, loadFailed: loaded === "failed", retryDetails,
  };
}
