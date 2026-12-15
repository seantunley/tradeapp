/**
 * Cockpit > Accounts (#1081): one page for a dealer user, with every action an admin can take on them. Replaces the
 * old dealer management cards, so nothing about a person is three screens down or in two places.
 *
 * Reads: the person's dealership roster (`/api/admin/dealers?dealership_id=`, the same bounded list the old screen
 * read, with phone, job title and submission count) once when opened and after each change. Photos are read only
 * when the photo editor opens.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Switch, Text, View, useWindowDimensions } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import DealerPhotosModal from "@/src/components/DealerPhotosModal";
import { EditDealerModal } from "@/src/features/dealers/EditDealerModal";
import { openResetPassword } from "@/src/features/dealers/ResetPasswordDialog";
import type { Dealer } from "@/src/features/dealers/model";
import { sastLocaleDateString } from "@/src/utils/sast";
import { ActionDialog } from "../admin-shell/ActionDialog";
import { AdminPage, Badge, Button, Card, PageHeader, useAdminUi, type Tone } from "../admin-shell/ui";
import { job, label, type Person, type Site } from "./access";

const STATUS: Record<Person["status"], [string, Tone]> = {
  active: ["Active", "ok"], invited: ["Invited", "info"], suspended: ["Suspended", "warn"], archived: ["Archived", "neutral"],
};

const MODES: Record<Person["mode"], string> = {
  none: "Off", group: "Entire group", province: "By province", direct: "Specific dealerships",
};

function reporting(p: Person): string {
  if (p.mode === "none" || !p.reporting_group_id) return "Off. They see only their own dealership.";
  const where = p.mode === "province" ? p.provinces.join(", ") : p.mode === "direct" ? label(p.direct.length, "dealership") : "";
  return "Read-only, " + MODES[p.mode].toLowerCase() + (where ? ": " + where : "") + ".";
}

export function PersonPage({ person, site, back, onReporting, onChanged }: {
  person: Person;
  site?: Site;
  /** Label and action of the way back, e.g. "Back to A Motors". */
  back: { label: string; go: () => void };
  /** Opens the regional reporting editor for this person. */
  onReporting: () => void;
  /** Called after any change, so the list behind this page is fresh when the admin goes back. */
  onChanged: () => void;
}) {
  const { c } = useAdminUi();
  const { user } = useAuth();
  const dlg = useDialog();
  const wide = useWindowDimensions().width >= 1180;
  const [dealer, setDealer] = useState<Dealer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [photos, setPhotos] = useState(false);
  const [factors, setFactors] = useState(false);
  const [gone, setGone] = useState(false);
  const home = person.dealership_id;

  const load = useCallback(() => {
    if (!home) return Promise.resolve();
    return apiFetch(`/api/admin/dealers?include_archived=true&dealership_id=${encodeURIComponent(home)}`).then((res) => {
      const found = (res.dealers as Dealer[] | undefined)?.find((d) => d.id === person.id) ?? null;
      setDealer(found);
      setError(found ? "" : "This person is no longer at this dealership.");
    }, (e: any) => setError(e?.message || "Couldn't load this person."));
  }, [home, person.id]);
  useEffect(() => { void load(); }, [load]);

  const changed = async () => { onChanged(); await load(); };
  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      toast.success(done);
      await changed();
    } catch (e: any) {
      toast.error("Couldn't make that change", e?.message || "Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const name = dealer ? `${dealer.dealer_info.first_name} ${dealer.dealer_info.last_name}`.trim() || person.name : person.name;
  const archived = !!dealer?.archived_at;
  const active = !!dealer && !archived && dealer.active !== false;
  const manager = !!(dealer?.is_manager ?? dealer?.is_pricing_agent);
  const cover = !!(dealer?.is_cover_agent ?? dealer?.is_pricing_agent);
  const status: Person["status"] = !dealer ? person.status : archived ? "archived" : !active ? "suspended" : person.status === "invited" ? "invited" : "active";
  const subs = dealer?.submission_count ?? 0;

  const permission = (key: "is_manager" | "is_cover_agent", next: boolean) =>
    run(key, () => apiFetch(`/api/admin/users/${person.id}/permissions`, { method: "PATCH", body: JSON.stringify({ [key]: next }) }),
      (key === "is_manager" ? "Manager" : "Give Cover") + (next ? " switched on" : " switched off"));

  const signIn = async () => {
    const next = !active;
    if (!next && !(await dlg.confirm({ title: "Stop " + name + " signing in?", message: "They are signed out everywhere now. Their cars and covers stay as they are.", confirmLabel: "Suspend", destructive: true }))) return;
    await run("active", () => apiFetch(`/api/admin/dealers/${person.id}/active`, { method: "POST", body: JSON.stringify({ active: next }) }),
      next ? name + " can sign in again" : name + " is suspended");
  };

  const archive = async () => {
    if (!dealer) return;
    if (archived) {
      if (!(await dlg.confirm({ title: "Restore " + name + "?", message: "They go back on the dealership's list and can sign in again.", confirmLabel: "Restore" }))) return;
      await run("archive", () => apiFetch(`/api/admin/dealers/${person.id}/restore`, { method: "POST" }), name + " is restored");
      return;
    }
    if (subs > 0) {
      if (!(await dlg.confirm({ title: "Archive " + name + "?",
        message: `They have ${label(subs, "submission")}, which are kept. They can't sign in and leave the dealership's list. You can restore them later.`,
        confirmLabel: "Archive", destructive: true }))) return;
      await run("archive", () => apiFetch(`/api/admin/dealers/${person.id}/archive`, { method: "POST" }), name + " is archived");
      return;
    }
    if (!(await dlg.confirm({ title: "Remove " + name + "?", message: "They have no submissions, so nothing is lost. The account moves to the trash.",
      confirmLabel: "Remove", destructive: true }))) return;
    setBusy("archive");
    try {
      await apiFetch(`/api/admin/dealers/${person.id}`, { method: "DELETE" });
      toast.success(name + " is removed");
      setGone(true);
      onChanged();
      back.go();
    } catch (e: any) {
      toast.error("Couldn't remove them", e?.message || "Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const muted = { color: c.textSecondary, fontSize: 13, lineHeight: 19 };
  const strong = { color: c.text, fontSize: 14, fontWeight: "600" as const };
  const line = (k: string, v?: string | null) => (
    <View key={k} style={{ flexDirection: "row", gap: 12, paddingVertical: 8, borderTopWidth: 1, borderColor: c.border }}>
      <Text style={[muted, { width: 130 }]}>{k}</Text>
      <Text selectable style={[strong, { flex: 1, fontWeight: "500" }]}>{v || "Not set"}</Text>
    </View>
  );
  const toggle = (title: string, hint: string, value: boolean, key: "is_manager" | "is_cover_agent") => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderTopWidth: 1, borderColor: c.border }}>
      <View style={{ flex: 1, gap: 3 }}><Text style={strong}>{title}</Text><Text style={muted}>{hint}</Text></View>
      <Switch accessibilityLabel={title} testID={"person-" + key} value={value} disabled={!dealer || archived || busy === key}
        onValueChange={(v) => void permission(key, v)} />
    </View>
  );
  const [statusLabel, tone] = STATUS[status] ?? STATUS.active;

  const left = (
    <View style={{ flex: wide ? 1.2 : undefined, gap: 16, minWidth: 0 }}>
      <Card title="Details" actions={<Button size="small" label="Edit details" testID="person-edit" disabled={!dealer} onPress={() => setEditing(true)} />}>
        {line("Email (sign-in)", dealer?.email || person.email)}
        {line("Phone", dealer?.dealer_info.phone)}
        {line("Job title", dealer?.dealer_info.job_title)}
        {line("Dealership", site?.name || person.base)}
        {line("Joined", dealer?.created_at ? sastLocaleDateString(dealer.created_at, undefined, { day: "numeric", month: "short", year: "numeric" }) : null)}
        {line("Submissions", dealer ? String(subs) : null)}
        <View style={{ alignItems: "flex-start", paddingTop: 10 }}>
          <Button size="small" label={dealer?.has_photos ? "Change photos" : "Add photos"} testID="person-photos" disabled={!dealer} onPress={() => setPhotos(true)} />
        </View>
      </Card>
      <Card title={"Permissions at " + (site?.name || person.base)} description="What they can do day to day at their own dealership.">
        {toggle("Manager", "Manage the team's valuations and see the dealership's figures.", manager, "is_manager")}
        {toggle("Give Cover", "Give cover on other dealerships' cars for this dealership.", cover, "is_cover_agent")}
        {person.group_name ? <Text style={[muted, { paddingTop: 8 }]}>Also group manager for {person.group_name}. Change that under Dealer groups.</Text> : null}
      </Card>
      <Card title="Regional reporting" description="Read-only reports across other dealerships in their group."
        actions={<Button size="small" label="Change" testID="person-reporting" onPress={onReporting} />}>
        <Text style={muted}>{reporting(person)}</Text>
      </Card>
    </View>
  );

  const right = (
    <View style={{ flex: wide ? 1 : undefined, gap: 16, minWidth: 0 }}>
      <Card title="Sign-in" description="Each of these signs them out everywhere.">
        <View style={{ gap: 10, alignItems: "flex-start" }}>
          <Button label="Reset password" testID="person-reset-password" disabled={!dealer || archived}
            onPress={() => dealer && void openResetPassword(dealer, user?.id, (id) => setBusy(id ? "password" : null), dlg)} />
          <Text style={muted}>Set a new password or have one made, to give them privately.</Text>
          <Button label="Reset two-factor" testID="person-reset-factors" disabled={!dealer || archived} onPress={() => setFactors(true)} />
          <Text style={muted}>For a lost phone or passkey. They set it up again at their next sign-in.</Text>
          <Button label={active ? "Suspend sign-in" : "Allow sign-in"} variant={active ? "danger" : "secondary"} testID="person-active"
            loading={busy === "active"} disabled={!dealer || archived} onPress={() => void signIn()} />
        </View>
      </Card>
      <Card title={archived ? "Archived" : "Remove"} description={archived ? "Archived people keep their history and can't sign in."
        : subs > 0 ? "They have submissions, so they are archived, not deleted." : "They have no submissions, so they can be removed."}>
        <View style={{ alignItems: "flex-start" }}>
          <Button label={archived ? "Restore" : subs > 0 ? "Archive" : "Remove"} variant={archived ? "secondary" : "danger"} testID="person-archive"
            loading={busy === "archive"} disabled={!dealer || gone} onPress={() => void archive()} />
        </View>
      </Card>
    </View>
  );

  return (
    <AdminPage scroll testID="person-page">
      <View style={{ alignItems: "flex-start", marginBottom: 12 }}>
        <Button label={"←  " + back.label} variant="ghost" onPress={back.go} />
      </View>
      <PageHeader title={name} description={(dealer?.email || person.email) + " · " + job(manager, cover)} actions={<Badge label={statusLabel} tone={tone} testID="person-status" />} />
      {error ? <Text accessibilityRole="alert" style={{ color: c.danger, marginBottom: 12 }}>{error}</Text> : null}
      {!home ? <Card title="No dealership" description="This person's dealership was deleted. Find them under another dealership, or ask support." /> :
        <View style={{ alignSelf: "stretch", flexDirection: wide ? "row" : "column", gap: 16, alignItems: wide ? "flex-start" : "stretch" }}>{left}{right}</View>}
      <EditDealerModal dealer={editing ? dealer : null} onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); void changed(); }} />
      <DealerPhotosModal dealer={photos && dealer ? { id: dealer.id, name, profile_pic: dealer.profile_pic, cover_photo: dealer.cover_photo } : null}
        onClose={() => setPhotos(false)} onSaved={() => { setPhotos(false); void changed(); }} />
      <ActionDialog visible={factors} testPrefix="person-factors" title={"Reset two-factor for " + name + "?"} confirmLabel="Reset two-factor"
        message="Their passkeys and authenticator app are removed and they are signed out. They set up a new one straight after their next password sign-in."
        note="Needs your passkey or authenticator code from the last 10 minutes."
        run={async () => { await apiFetch(`/api/admin/users/${person.id}/mfa`, { method: "DELETE" }); toast.success("Two-factor reset for " + name); onChanged(); }}
        onClose={() => setFactors(false)} />
    </AdminPage>
  );
}
