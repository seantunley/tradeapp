import React, { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { AdminDialog } from "@/src/features/admin-shell/AdminDialog";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { colors, radius, spacing } from "@/src/theme";
import type { DealershipStub } from "@/src/features/dealers/dealerTypes";
import type { Dealer } from "@/src/features/dealers/model";

type Group = {
  id: string;
  name: string;
  dealership_ids: string[];
  managers: { id: string; email: string; dealer_info?: { first_name?: string; last_name?: string } }[];
};

/**
 * User Manager → Dealer groups: a group is a set of dealerships; its group managers sign in once and work across
 * all of them (backend core/tenancy.py). Admin only.
 */
export function DealerGroupsModal({ visible, onClose, dealerships, dealers, choicesFailed }: {
  visible: boolean;
  onClose: () => void;
  dealerships: Pick<DealershipStub, "id" | "name">[];
  dealers: Pick<Dealer, "id" | "email">[];
  choicesFailed?: boolean;
}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [picked, setPicked] = useState<string[]>([]);
  const [managerQuery, setManagerQuery] = useState<Record<string, string>>({});

  const [pending, setPending] = useState<{ group: Group; site?: string; affected: number; confirmation: string }>();
  const [busy, setBusy] = useState(false);
  const [billing, setBilling] = useState<string[]>([]); // what the last change did to billing, in the server's words
  const stepUp = useStepUp();
  const [preview, setPreview] = useState<AbortController>();
  useEffect(() => () => preview?.abort(), [preview, visible]);
  const dismiss = () => {
    preview?.abort();
    setPending(undefined);
    setRenaming(undefined);
    setBusy(false);
    setBilling([]);
    onClose();
  };
  const fetchGroups = () => apiFetch("/api/admin/dealer-groups").then((r: any) => (r?.groups || []) as Group[]);
  const load = useCallback(async () => {
    try {
      setGroups(await fetchGroups());
      setError(null);
    } catch (e: any) {
      setError(e?.message || "Could not load groups");
    }
  }, []);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    fetchGroups()
      .then((g) => live && (setGroups(g), setError(null)))
      .catch((e: any) => live && setError(e?.message || "Could not load groups"));
    return () => {
      live = false;
    };
  }, [visible]);

  const run = async (fn: (generation: number) => Promise<unknown>) => {
    setBusy(true);
    try {
      const sent = await stepUp.send(authGeneration(), async (generation) => {
        const done = await fn(generation) as { billing?: string[] } | undefined;
        setBilling(done?.billing ?? []);
        return true;
      });
      if (!sent) return; // the sign-in check was cancelled: nothing was changed
      await load();
      toast.success("Dealer groups updated", "The change is saved.");
    } catch (e: any) {
      setError(e?.message || "That didn't work");
    } finally { setBusy(false); }
  };
  const review = async (group: Group, site?: string) => {
    preview?.abort();
    const controller = new AbortController();
    setPreview(controller);
    setBusy(true); setError(null);
    try {
      const suffix = site ? "?removed=" + encodeURIComponent(site) : "";
      const impact = await apiFetch("/api/admin/dealer-groups/" + encodeURIComponent(group.id) + "/reporting-impact" + suffix, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setPending({ group, site, affected: impact.affected, confirmation: impact.confirmation });
    } catch (e: any) { if (!controller.signal.aborted) setError(e.message || "Could not check reporting access"); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  const confirm = () => {
    if (!pending || busy) return;
    const { group, site, confirmation } = pending;
    setPending(undefined);
    void run(() => apiFetch("/api/admin/dealer-groups/" + encodeURIComponent(group.id) + "?confirmation=" + confirmation,
      site ? { method: "PATCH", body: JSON.stringify({ dealership_ids: group.dealership_ids.filter(d => d !== site) }) }
        : { method: "DELETE" }));
  };
  const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const dealershipChips = (selected: string[], onToggle: (id: string) => void, prefix: string) => (
    <View style={s.wrap}>
      {dealerships.map((d) => (
        <Pressable disabled={busy} key={d.id} testID={`${prefix}-${d.id}`} onPress={() => onToggle(d.id)}
          style={[s.chip, selected.includes(d.id) && s.chipOn]}>
          <Text style={[s.chipText, selected.includes(d.id) && s.chipTextOn]}>{d.name}</Text>
        </Pressable>
      ))}
    </View>
  );

  return (<>
    <AdminDialog visible={visible} size="form" testID="dealer-groups-modal" title="Dealer groups" onClose={dismiss} closeTestID="dealer-groups-close"
      description="A group manager signs in once and works across every dealership in their group.">
          {choicesFailed ? <Text style={s.error}>Couldn’t load all choices. Close and reopen Dealer groups to retry.</Text> : null}
          {error ? <Text style={s.error}>{error}</Text> : null}
          {billing.length ? <View style={s.group} testID="dealer-groups-billing">
            <Text style={s.groupName}>Billing changed with it</Text>
            {billing.map((note) => <Text key={note} style={s.body}>{note}</Text>)}
          </View> : null}
          {pending ? <View style={s.group}>
            <Text style={s.groupName}>{pending.site
              ? "Remove " + dealerships.find(d => d.id === pending.site)?.name + " from " + pending.group.name + "?"
              : "Delete " + pending.group.name + "?"}</Text>
            <Text style={s.body}>{pending.affected} {pending.affected === 1 ? "person will" : "people will"} lose some or all reporting access.</Text>
            <Text style={s.hint}>{pending.site
              ? "Users based here lose regional reporting. Individual assignments to this dealership are removed. Adding it back won’t restore those permissions."
              : "All reporting assignments and group manager links will be removed. Restoring the group won’t restore them."}</Text>
            <View style={s.head}>
              <Pressable accessibilityRole="button" onPress={() => setPending(undefined)}><Text style={s.link}>Cancel</Text></Pressable>
              <Pressable accessibilityRole="button" testID="confirm-group-removal" onPress={confirm}>
                <Text style={s.danger}>{pending.site ? "Remove dealership" : "Delete group"}</Text>
              </Pressable>
            </View>
          </View> : <View pointerEvents={busy ? "none" : "auto"} style={{ gap: spacing.md }}>
            {groups.map((g) => {
              const q = (managerQuery[g.id] || "").trim().toLowerCase();
              const matches = q.length < 2 ? [] : dealers.filter((d) => d.email.toLowerCase().includes(q)
                && !g.managers.some((m) => m.id === d.id)).slice(0, 5);
              return (
                <View key={g.id} style={s.group} testID={`group-${g.id}`}>
                  {renaming?.id === g.id ? <View style={s.head}>
                    <TextInput value={renaming.name} onChangeText={(t) => setRenaming({ id: g.id, name: t })} autoFocus maxLength={120}
                      accessibilityLabel="Group name" style={[s.input, { flex: 1 }]} testID={`group-${g.id}-name`} />
                    <Pressable accessibilityRole="button" onPress={() => setRenaming(undefined)}><Text style={s.link}>Cancel</Text></Pressable>
                    <Pressable accessibilityRole="button" testID={`group-${g.id}-rename-save`} disabled={!renaming.name.trim()} onPress={() => run(async () => {
                      const done = await apiFetch(`/api/admin/dealer-groups/${g.id}`, { method: "PATCH", body: JSON.stringify({ name: renaming.name.trim() }) });
                      setRenaming(undefined);
                      return done;
                    })}><Text style={s.link}>Save</Text></Pressable>
                  </View> : <View style={s.head}>
                    <Text style={[s.groupName, { flex: 1 }]}>{g.name}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={"Rename " + g.name} testID={`group-${g.id}-rename`}
                      onPress={() => setRenaming({ id: g.id, name: g.name })}>
                      <Text style={s.link}>Rename</Text>
                    </Pressable>
                    <Pressable disabled={busy} onPress={() => review(g)}>
                      <Text style={s.danger}>Delete group</Text>
                    </Pressable>
                  </View>}
                  {dealershipChips(g.dealership_ids, (id) => g.dealership_ids.includes(id) ? review(g, id) : run(() => apiFetch(`/api/admin/dealer-groups/${g.id}`, {
                    method: "PATCH", body: JSON.stringify({ dealership_ids: toggle(g.dealership_ids, id) }),
                  })), `group-${g.id}-dealership`)}
                  <Text style={s.label}>Group managers</Text>
                  {g.managers.length ? g.managers.map((m) => (
                    <View key={m.id} style={s.head}>
                      <Text style={s.body}>{m.email}</Text>
                      <Pressable testID={`remove-manager-${m.id}`} onPress={() => run((generation) => apiFetch(
                        `/api/admin/users/${m.id}/dealer-group`, { method: "PUT", generation, body: JSON.stringify({ group_id: null }) }))}>
                        <Text style={s.danger}>Remove</Text>
                      </Pressable>
                    </View>
                  )) : <Text style={s.hint}>None yet.</Text>}
                  <TextInput placeholder="Add a manager: type their email" placeholderTextColor={colors.textSecondary}
                    value={managerQuery[g.id] || ""} onChangeText={(t) => setManagerQuery({ ...managerQuery, [g.id]: t })}
                    style={s.input} testID={`group-${g.id}-manager-search`} autoCapitalize="none" />
                  {matches.map((d) => (
                    <Pressable key={d.id} testID={`add-manager-${d.id}`} onPress={() => {
                      setManagerQuery({ ...managerQuery, [g.id]: "" });
                      run((generation) => apiFetch(`/api/admin/users/${d.id}/dealer-group`,
                        { method: "PUT", generation, body: JSON.stringify({ group_id: g.id }) }));
                    }}>
                      <Text style={s.link}>+ {d.email}</Text>
                    </Pressable>
                  ))}
                </View>
              );
            })}
            <View style={s.group}>
              <Text style={s.groupName}>New group</Text>
              <TextInput placeholder="Group name" placeholderTextColor={colors.textSecondary} value={name}
                onChangeText={setName} style={s.input} testID="new-group-name" />
              {dealershipChips(picked, (id) => setPicked(toggle(picked, id)), "new-group-dealership")}
              <Pressable testID="new-group-create" disabled={!name.trim()} style={[s.button, !name.trim() && { opacity: 0.4 }]}
                onPress={() => run(async () => {
                  const made = await apiFetch("/api/admin/dealer-groups", { method: "POST", body: JSON.stringify({ name, dealership_ids: picked }) });
                  setName("");
                  setPicked([]);
                  return made;
                })}>
                <Text style={s.buttonText}>Create group</Text>
              </Pressable>
            </View>
          </View>}
    </AdminDialog>
    {stepUp.prompt}
  </>);
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.paper, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm, maxWidth: 720,
    width: "100%", alignSelf: "center", borderWidth: 1, borderColor: colors.border },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  groupName: { color: colors.text, fontSize: 15, fontWeight: "700" },
  group: { gap: spacing.sm, padding: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  hint: { color: colors.textSecondary, fontSize: 13 },
  label: { color: colors.textSecondary, fontSize: 12, fontWeight: "600" },
  body: { color: colors.text, fontSize: 14 },
  link: { color: colors.primary, fontWeight: "600" },
  danger: { color: "#F87171", fontWeight: "600" },
  error: { color: "#F87171" },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: { paddingHorizontal: spacing.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.text, fontSize: 13 },
  chipTextOn: { color: colors.onPrimary, fontWeight: "600" },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, padding: spacing.sm, color: colors.text },
  button: { backgroundColor: colors.primary, borderRadius: radius.sm, padding: spacing.sm, alignItems: "center" },
  buttonText: { color: colors.onPrimary, fontWeight: "700" },
});
