/** Users & permissions (#152): the admins and their security-operator permission, adding an admin, and granting or
 *  removing the permission. The calls throw the server's refusal (including its step-up request) to ActionDialog. */
import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";

export type StaffRow = {
  id: string;
  name: string;
  email: string;
  /** Missing from a server older than this app. */
  first_name?: string;
  last_name?: string;
  phone?: string;
  me: boolean;
  status: "active" | "locked" | "held" | "inactive";
  created_at?: string | null;
  two_factor: { totp: boolean; passkeys: number };
  security_operator: boolean;
  operator_since?: string | null;
  operator_granted_by?: string | null;
};
export type Staff = { admins: StaffRow[]; usable_operators: number };
export type NewAdmin = { email: string; first_name: string; last_name: string; password: string; reason: string };

const LOAD_FAILED = "Couldn't load the admins.";

export function useAdminStaff() {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useCallback(() => apiFetch("/api/admin/staff") as Promise<Staff>, []);
  const apply = useCallback((d: Staff) => { setStaff(d); setError(null); }, []);
  const fail = useCallback((e: any) => setError(e?.message || LOAD_FAILED), []);
  const loading = useLoadOnOpen(request, { apply, fail });
  const reload = useCallback(() => request().then(apply, fail), [request, apply, fail]);

  const addAdmin = useCallback(async (body: NewAdmin) => {
    await apiFetch("/api/admin/staff", { method: "POST", body: JSON.stringify(body) });
    toast.success("Admin added", `${body.first_name} ${body.last_name} sets up two-factor at their first sign-in.`);
    void reload();
  }, [reload]);

  const setOperator = useCallback(async (row: StaffRow, enabled: boolean, reason: string) => {
    await apiFetch(`/api/admin/users/${row.id}/security-operator`, { method: "PUT", body: JSON.stringify({ enabled, reason }) });
    toast.success(enabled ? "Security operator granted" : "Security operator removed", row.name);
    void reload();
  }, [reload]);

  return { staff, loading, error, reload, addAdmin, setOperator };
}
