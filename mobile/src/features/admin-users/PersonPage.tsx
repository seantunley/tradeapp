/**
 * Cockpit > Accounts (#1081): one page for a dealer user, with every action an admin can take on them. Replaces the
 * old dealer management cards, so nothing about a person is three screens down or in two places.
 *
 * Reads: this one person (`/api/admin/dealers/{id}/summary`, #1086: details, permissions, dealership and lifetime
 * submission count, with no photos) once when opened and after each change. Photos are read only when the photo
 * editor opens.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Switch, Text, View, useWindowDimensions } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import DealerPhotosModal from "@/src/components/DealerPhotosModal";
import { EditDealerModal } from "@/src/features/dealers/EditDealerModal";
import { openResetPassword } from "@/src/features/dealers/ResetPasswordDialog";
import type { Dealer } from "@/src/features/dealers/model";
import { ActionDialog } from "../admin-shell/ActionDialog";
import { DealershipPicker, type PickedDealership } from "./DealershipPicker";
import { useStepUp } from "../admin-shell/useStepUp";
import { AdminPage, Badge, Button, Card, PageHeader, useAdminUi, type Tone } from "../admin-shell/ui";
import { job, label, type Person, type Site } from "./access";
import { adminDay } from "@/src/features/admin-shell/dates";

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
  /** Opens the regional reporting editor with this person as they are now (permissions read on this page). */
  onReporting: (current: Person) => void;
  /** Called after any change, so the list behind this page is fresh when the admin goes back. */
  onChanged: () => void;
}) {
  const { c } = useAdminUi();
  const { user } = useAuth();
  const dlg = useDialog();
  const stepUp = useStepUp();
  const wide = useWindowDimensions().width >= 1180;
  const [dealer, setDealer] = useState<Dealer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [photos, setPhotos] = useState(false);
  const [factors, setFactors] = useState<number | null>(null); // the session the reset was asked under
  const [gone, setGone] = useState(false);
  const [moving, setMoving] = useState<number | null>(null); // the session the move was asked under
  const [to, setTo] = useState<PickedDealership | null>(null);
  const home = person.dealership_id || null;

  /** Reads under session `asked`; an answer that arrives after the session changed is dropped. Every action needs a
   *  current read of this person at this dealership (#1091 review): a moved or removed person, or a failed read, clears
   *  it, so nothing acts on what the page showed before. */
  const load = useCallback((asked: number) => {
    return apiFetch(`/api/admin/dealers/${encodeURIComponent(person.id)}/summary`, { generation: asked }).then((res) => {
      if (asked !== authGeneration()) return;
      const read = (res.dealer as Dealer | undefined) ?? null;
      const found = read && (read.dealership_id || null) === home ? read : null;
      setDealer(found);
      setError(found ? "" : "This person is no longer at this dealership.");
    }, (e: any) => {
      if (asked !== authGeneration()) return;
      setDealer(null);
      // Only the route's own answer means the person is gone. A server without the route (an older API during a
      // rollout) also answers 404, with the framework's "Not Found": that is a failed read, not a removed person.
      if (e?.status === 404 && e?.data?.detail === "Dealer not found") setError("This person is no longer at this dealership.");
      else setError("Couldn't load this person. Go back and open them again.");
    });
  }, [home, person.id]);
  useEffect(() => { void load(authGeneration()); }, [load]);
  const changed = () => { onChanged(); void load(authGeneration()); };

  // One change at a time (#1084 review): the server merges both permission flags on each write, so two overlapping
  // writes could undo each other. `flight` blocks a second start at once; `busy` greys every action while one runs.
  const flight = useRef(false);
  /** Runs one change decided under session `asked` (taken before any confirmation): the request is refused if the
   *  session changed meanwhile, and a late answer under another session shows nothing and reloads nothing. The one
   *  change of session it follows is its own: a fresh sign-in check the server asked for (useStepUp). */
  const run = async (key: string, asked: number, work: (generation: number) => Promise<unknown>, done: string, after?: () => void) => {
    if (flight.current || asked !== authGeneration()) return;
    flight.current = true;
    setBusy(key);
    let session = asked;
    try {
      const sent = await stepUp.send(asked, async (generation) => {
        session = generation;
        await work(generation);
        return true;
      });
      if (!sent || session !== authGeneration()) return;
      toast.success(done);
      onChanged();
      if (after) after(); else await load(session);
    } catch (e: any) {
      if (session === authGeneration()) toast.error("Couldn't make that change", e?.message || "Please try again.");
    } finally {
      flight.current = false;
      setBusy(null);
    }
  };

  const name = dealer ? `${dealer.dealer_info.first_name} ${dealer.dealer_info.last_name}`.trim() || person.name : person.name;
  const archived = !!dealer?.archived_at;
  const active = !!dealer && !archived && dealer.active !== false;
  const manager = !!(dealer?.is_manager ?? dealer?.is_pricing_agent);
  const cover = !!(dealer?.is_cover_agent ?? dealer?.is_pricing_agent);
  // Sign-in looks at the dealership too: nobody at one that is switched off can sign in, whatever their own state (#1499).
  const siteOff = dealer?.dealership?.active === false;
  const status: Person["status"] = !dealer ? person.status : archived ? "archived" : !active || siteOff ? "suspended" : person.status === "invited" ? "invited" : "active";
  const subs = dealer?.submission_count ?? 0;
  const homeless = !home || dealer?.dealership === null; // none, or one that was deleted
  const move = <Button size="small" label="Move to another dealership" testID="person-move" disabled={!dealer || archived || busy !== null}
    onPress={() => { setTo(null); setMoving(authGeneration()); }} />;

  const permission = (key: "is_manager" | "is_cover_agent", next: boolean) =>
    run(key, authGeneration(), (generation) => apiFetch(`/api/admin/users/${person.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ [key]: next }), generation }),
      (key === "is_manager" ? "Manager" : "Give Cover") + (next ? " switched on" : " switched off"));

  const signIn = async () => {
    const asked = authGeneration();
    const next = !active;
    if (!next && !(await dlg.confirm({ title: "Stop " + name + " signing in?", message: "They are signed out everywhere now. Their cars and covers stay as they are.", confirmLabel: "Suspend", destructive: true }))) return;
    await run("active", asked, (generation) => apiFetch(`/api/admin/dealers/${person.id}/active`,
      { method: "POST", body: JSON.stringify({ active: next }), generation }),
      next ? name + " can sign in again" : name + " is suspended");
  };

  /** Asked before the form opens: the check makes a new session, and that would close the form. */
  const resetPassword = async () => {
    if (!dealer || flight.current) return;
    flight.current = true;
    setBusy("password");
    const ready = await stepUp.ready();
    flight.current = false;
    setBusy(null);
    if (ready) void openResetPassword(dealer, user?.id, (id) => setBusy(id ? "password" : null), dlg);
  };

  const archive = async () => {
    if (!dealer) return;
    const asked = authGeneration();
    const post = (path: string) => (generation: number) => apiFetch(`/api/admin/dealers/${person.id}/${path}`, { method: "POST", generation });
    if (archived) {
      if (!(await dlg.confirm({ title: "Restore " + name + "?", message: siteOff
        ? "They go back on the dealership's list. Their dealership is switched off, so they can't sign in until it is switched on again."
        : "They go back on the dealership's list and can sign in again.", confirmLabel: "Restore" }))) return;
      await run("archive", asked, post("restore"), name + " is restored");
      return;
    }
    if (subs > 0) {
      if (!(await dlg.confirm({ title: "Archive " + name + "?",
        message: `They have ${label(subs, "submission")}, which are kept. They can't sign in and leave the dealership's list. You can restore them later.`,
        confirmLabel: "Archive", destructive: true }))) return;
      await run("archive", asked, post("archive"), name + " is archived");
      return;
    }
    if (!(await dlg.confirm({ title: "Remove " + name + "?", message: "They have no submissions, so nothing is lost. The account moves to the trash.",
      confirmLabel: "Remove", destructive: true }))) return;
    await run("archive", asked, (generation) => apiFetch(`/api/admin/dealers/${person.id}`, { method: "DELETE", generation }),
      name + " is removed", () => { setGone(true); back.go(); });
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
      <Switch accessibilityLabel={title} testID={"person-" + key} value={value} disabled={!dealer || archived || busy !== null}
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
        {line("Joined", adminDay(dealer?.created_at) || null)}
        {line("Submissions", dealer ? String(subs) : null)}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, paddingTop: 10 }}>
          {move}
          <Button size="small" label={dealer?.has_photos ? "Change photos" : "Add photos"} testID="person-photos" disabled={!dealer} onPress={() => setPhotos(true)} />
        </View>
      </Card>
      <Card title={"Permissions at " + (site?.name || person.base)} description="What they can do day to day at their own dealership.">
        {toggle("Manager", "Manage the team's valuations and see the dealership's figures.", manager, "is_manager")}
        {toggle("Give Cover", "Give cover on other dealerships' cars for this dealership.", cover, "is_cover_agent")}
        {person.group_name ? <Text style={[muted, { paddingTop: 8 }]}>Also group manager for {person.group_name}. Change that under Dealer groups.</Text> : null}
      </Card>
      <Card title="Regional reporting" description="Read-only reports across other dealerships in their group."
        actions={<Button size="small" label="Change" testID="person-reporting" disabled={!dealer || busy !== null}
          onPress={() => dealer && onReporting({ ...person, manager, cover })} />}>
        <Text style={muted}>{reporting(person)}</Text>
      </Card>
    </View>
  );

  const right = (
    <View style={{ flex: wide ? 1 : undefined, gap: 16, minWidth: 0 }}>
      <Card title="Sign-in" description="Each of these signs them out everywhere.">
        <View style={{ gap: 10, alignItems: "flex-start" }}>
          <Button label="Reset password" testID="person-reset-password" disabled={!dealer || archived || busy !== null}
            onPress={() => void resetPassword()} />
          <Text style={muted}>Set a new password or have one made, to give them privately.</Text>
          <Button label="Reset two-factor" testID="person-reset-factors" disabled={!dealer || archived || busy !== null} onPress={() => setFactors(authGeneration())} />
          <Text style={muted}>For a lost phone or passkey. They set it up again at their next sign-in.</Text>
          <Button label={active ? "Suspend sign-in" : "Allow sign-in"} variant={active ? "danger" : "secondary"} testID="person-active"
            loading={busy === "active"} disabled={!dealer || archived || (!active && siteOff) || (busy !== null && busy !== "active")} onPress={() => void signIn()} />
          {siteOff ? <Text style={muted}>Their dealership is switched off, so nobody there can sign in. Switch it on under Accounts first.</Text> : null}
        </View>
      </Card>
      <Card title={archived ? "Archived" : "Remove"} description={archived ? "Archived people keep their history and can't sign in."
        : subs > 0 ? "They have submissions, so they are archived, not deleted." : "They have no submissions, so they can be removed."}>
        <View style={{ alignItems: "flex-start" }}>
          <Button label={archived ? "Restore" : subs > 0 ? "Archive" : "Remove"} variant={archived ? "secondary" : "danger"} testID="person-archive"
            loading={busy === "archive"} disabled={!dealer || gone || (busy !== null && busy !== "archive")} onPress={() => void archive()} />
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
      <View style={{ alignSelf: "stretch", flexDirection: wide ? "row" : "column", gap: 16, alignItems: wide ? "flex-start" : "stretch" }}>
        {homeless ? <View style={{ flex: wide ? 1.2 : undefined, minWidth: 0 }}>
          <Card title="No dealership" description={"This person's dealership no longer exists, so they have nowhere to work. Move them to another dealership."
            + (archived ? " Restore them first." : "")}>
            <View style={{ alignItems: "flex-start" }}>{move}</View>
          </Card></View> : left}{right}</View>
      <EditDealerModal dealer={editing ? dealer : null} onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); changed(); }} />
      <DealerPhotosModal dealer={photos && dealer ? { id: dealer.id, name, profile_pic: dealer.profile_pic, cover_photo: dealer.cover_photo } : null}
        onClose={() => setPhotos(false)} onSaved={() => { setPhotos(false); changed(); }} />
      <ActionDialog visible={factors !== null} generation={factors ?? undefined} testPrefix="person-factors" title={"Reset two-factor for " + name + "?"} confirmLabel="Reset two-factor"
        message="Their passkeys and authenticator app are removed and they are signed out. They set up a new one straight after their next password sign-in."
        note="Needs your passkey or authenticator code from the last 10 minutes."
        run={async (generation) => {
          await apiFetch(`/api/admin/users/${person.id}/mfa`, { method: "DELETE", generation });
          if (generation === authGeneration()) { toast.success("Two-factor reset for " + name); onChanged(); }
        }}
        onClose={() => setFactors(null)} />
      <ActionDialog visible={moving !== null} generation={moving ?? undefined} testPrefix="person-move" size="form" title={"Move " + name + " to another dealership"}
        confirmLabel="Move" confirmDisabled={!to}
        note="Needs your passkey or authenticator code from the last 10 minutes."
        run={async (generation) => {
          await apiFetch(`/api/admin/dealers/${person.id}/move`, { method: "POST", generation,
            body: JSON.stringify({ dealership_id: to?.id, from_dealership_id: home }) });
          if (generation !== authGeneration()) return;
          toast.success(name + " now works at " + to?.name);
          onChanged();
          back.go();
        }}
        onClose={() => setMoving(null)}>
        <DealershipPicker value={to} onChange={setTo} exclude={home} />
        <View style={{ gap: 6 }}>
          {["They are signed out everywhere, and sign in again with the same email and password.",
            "Manager and Give Cover are switched off. Switch on what they need at the new dealership.",
            "Group manager or regional reporting is removed if that group doesn't include the new dealership.",
            "Their valuations, stock and reports stay with the old dealership, and they no longer see them. Ask someone there to follow up covers on those cars.",
            "Their saved drafts go to the trash.",
            "Someone who has given covers can't be moved, because the covers belong to the old dealership.",
          ].map((t) => <Text key={t} style={muted}>{"•  " + t}</Text>)}
        </View>
      </ActionDialog>
      {stepUp.prompt}
    </AdminPage>
  );
}
