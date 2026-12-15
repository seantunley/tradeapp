/**
 * Cockpit > Secrets register (#1163): every secret, credential and outside account this deployment depends on, with
 * what it is for, where its value lives, who owns it, when it last changed and how to change it. Never the value:
 * the values stay in Railway, the sealed cockpit settings and the owner's password manager.
 *
 * The list comes from the server's catalogue (backend/core/secrets_register.py), which CI keeps complete, so a new
 * secret appears here when the code that needs it is deployed. An admin fills in the owner, the date and where the
 * backup copy is kept, and can add outside accounts the code does not know about.
 *
 * Speed and cost: one small read when the screen opens and the answer of each save (one request per save); nothing is
 * polled. Filtering and searching happen on the device. The register is read again only after a save was refused as
 * made from an old copy; if that read fails, a banner says the list may be out of date and offers to read it again.
 */
import React, { useCallback, useMemo, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import KeyRound from "lucide-react-native/icons/key-round";
import Plus from "lucide-react-native/icons/plus";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { AdminPage, Badge, Button, Card, EmptyState, PageHeader, Table, useAdminUi, type Column } from "@/src/features/admin-shell/ui";
import { Chip, Note } from "@/src/features/admin-notifications/parts";
import { BASE, PLACE_SHORT, day, errorText, matches, needsDetails, recordedDay, type Entry, type Filter, type RegisterView } from "./api";
import { EntrySheet } from "./EntrySheet";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "needs", label: "Needs details" },
  { key: "confirm", label: "To confirm" },
  { key: "railway", label: "Railway" },
  { key: "cockpit", label: "Cockpit" },
  { key: "account", label: "Provider accounts" },
];

function Stat({ label, value, tone, testID }: { label: string; value: number; tone?: "warn"; testID: string }) {
  const { c } = useAdminUi();
  return (
    <View testID={testID} style={{ flexGrow: 1, flexBasis: 150, borderWidth: 1, borderColor: c.border, backgroundColor: c.card,
      borderRadius: 10, paddingHorizontal: 16, paddingVertical: 12, gap: 2 }}>
      <Text style={{ color: tone === "warn" && value > 0 ? c.warn : c.text, fontSize: 24, fontWeight: "700" }}>{value}</Text>
      <Text style={{ color: c.textSecondary, fontSize: 13 }}>{label}</Text>
    </View>
  );
}

export default function SecretsRegisterScreen() {
  const { c } = useAdminUi();
  const [view, setView] = useState<RegisterView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null); // an entry's id, or "new"
  const loads = useRef(0);

  /** Reads the register again. True only when this read's answer is now on screen. */
  const load = useCallback(async (): Promise<boolean> => {
    const n = ++loads.current;
    try {
      const v = (await apiFetch(BASE)) as RegisterView;
      if (n !== loads.current) return false;
      setView(v);
      setLoadError(null);
      return true;
    } catch (e) {
      if (n === loads.current) setLoadError(errorText(e));
      return false;
    }
  }, []);
  const firstRead = useCallback(() => apiFetch(BASE) as Promise<RegisterView>, []);
  useLoadOnOpen(firstRead, {
    apply: (v) => { if (loads.current === 0) { setView(v); setLoadError(null); } },
    fail: (e) => { if (loads.current === 0) setLoadError(errorText(e)); },
  });

  const columns = useMemo<Column<Entry>[]>(() => [
    { key: "name", label: "Secret or account", flex: 3,
      render: (e) => (
        <View style={{ gap: 2, minWidth: 0, paddingVertical: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{e.name}</Text>
            {!e.confirmed ? <Badge tone="warn" label="To confirm" /> : null}
          </View>
          <Text numberOfLines={2} style={{ color: c.textSecondary, fontSize: 13, lineHeight: 18 }}>{e.purpose}</Text>
        </View>
      ) },
    { key: "lives", label: "Where the value lives", flex: 2,
      render: (e) => (
        <View style={{ gap: 3, minWidth: 0 }}>
          <Text style={{ color: c.text, fontSize: 13 }}>
            {e.custom ? (e.where || "Not recorded") : e.lives.map((p) => PLACE_SHORT[p] || p).join(" and ")}
          </Text>
          {e.settings.length ? (
            <Text numberOfLines={1} style={{ color: c.textDisabled, fontSize: 12 }}>
              {e.settings.every((s) => e.set_here[s]) ? "Set on this server"
                : e.settings.some((s) => e.set_here[s]) ? "Partly set on this server" : "Not set on this server"}
            </Text>
          ) : null}
        </View>
      ) },
    { key: "owner", label: "Owner", flex: 1.3,
      render: (e) => <Text style={{ color: e.owner ? c.text : c.textDisabled, fontSize: 13 }}>{e.owner || "Not recorded"}</Text> },
    { key: "changed", label: "Last changed", flex: 1.4,
      render: (e) => (
        <Text style={{ color: e.last_changed || e.installed_at ? c.text : c.textDisabled, fontSize: 13 }}>
          {e.last_changed ? recordedDay(e.last_changed) : e.installed_at ? `Installed ${day(e.installed_at)}` : "Not recorded"}
        </Text>
      ) },
  ], [c]);

  if (!view) {
    return (
      <AdminPage scroll testID="admin-secrets">
        <PageHeader title="Secrets register" />
        <Card>
          <EmptyState icon={KeyRound} title={loadError ? "Couldn't load the register" : "Loading…"} detail={loadError || undefined}
            action={loadError ? <Button label="Try again" onPress={() => void load()} /> : undefined} />
        </Card>
      </AdminPage>
    );
  }

  const shown = view.entries.filter((e) => matches(e, filter, search));
  const opened = open === "new" ? "new" : view.entries.find((e) => e.id === open) || null;
  return (
    <AdminPage scroll testID="admin-secrets">
      <PageHeader title="Secrets register"
        description="Every secret and account this deployment depends on: what it is for, where its value lives and how to change it."
        actions={<Button testID="secrets-add" icon={Plus} variant="primary" label="Add an account" onPress={() => setOpen("new")} />} />
      <Note tone="dashed" testID="secrets-rule" style={{ marginBottom: 16 }}>
        This page never holds a password, key or token. Keep the values in your password manager, with its recovery
        sheet printed and stored offline, and record here only where each one is kept.
      </Note>
      {loadError ? (
        <Note tone="warn" testID="secrets-outdated" style={{ marginBottom: 16 }}
          action={<Button testID="secrets-reload" label="Read it again" onPress={() => void load()} />}>
          {`This list may be out of date: the register could not be read again (${loadError}). Read it again before changing anything.`}
        </Note>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <Stat testID="secrets-stat-all" label="Secrets and accounts" value={view.entries.length} />
        <Stat testID="secrets-stat-owner" label="Without an owner" value={view.entries.filter((e) => !e.owner).length} tone="warn" />
        <Stat testID="secrets-stat-changed" label="Without a last-changed date"
          value={view.entries.filter((e) => !(e.last_changed || e.installed_at)).length} tone="warn" />
        <Stat testID="secrets-stat-confirm" label="To confirm" value={view.entries.filter((e) => !e.confirmed).length} tone="warn" />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 16 }}>
        {FILTERS.map((f) => (
          <Chip key={f.key} testID={`secrets-filter-${f.key}`} label={f.label} on={filter === f.key} onPress={() => setFilter(f.key)} />
        ))}
        <TextInput testID="secrets-search" accessibilityLabel="Search the register" value={search} onChangeText={setSearch}
          placeholder="Search by name, provider, owner or setting" placeholderTextColor={c.textDisabled} autoCapitalize="none" autoCorrect={false}
          style={{ flexGrow: 1, flexBasis: 260, borderWidth: 1, borderColor: c.border, backgroundColor: c.card, borderRadius: 8,
            paddingHorizontal: 10, paddingVertical: 7, minHeight: 34, color: c.text, fontSize: 14 }} />
      </View>
      {shown.length === 0 ? (
        <Card>
          <EmptyState icon={KeyRound} title="Nothing matches"
            detail={filter === "needs" ? "Every entry has an owner and a date." : "Try another filter or search."} />
        </Card>
      ) : view.groups.map((g) => {
        const rows = shown.filter((e) => e.group === g.id);
        if (!rows.length) return null;
        const missing = rows.filter(needsDetails).length;
        return (
          <Card key={g.id} flush testID={`secrets-group-${g.id}`} title={g.label} style={{ marginBottom: 16 }}
            description={missing ? `${rows.length} listed, ${missing} still need an owner or a date` : `${rows.length} listed`}>
            <Table columns={columns} rows={rows} rowKey={(e) => e.id} sort={null} onSort={() => {}}
              onRowPress={(e) => setOpen(e.id)} selectedKey={open} rowTestID={(e) => `secrets-row-${e.id}`} />
          </Card>
        );
      })}
      {opened ? (
        <EntrySheet key={opened === "new" ? "new" : opened.id} entry={opened} view={view} onClose={() => setOpen(null)}
          onStale={load}
          onSaved={(next, message) => { loads.current += 1; setView(next); setLoadError(null); setOpen(null); toast.success(message); }} />
      ) : null}
    </AdminPage>
  );
}
