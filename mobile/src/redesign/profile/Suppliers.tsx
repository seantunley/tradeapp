/**
 * Recon suppliers (#627): the dealership's own workshops (windscreens, tyres, panel beating...). A manager picks one
 * for a supplier's quote in Recon costs and for a repair invoice after a deal; no dealer screen assigns one to a line. Phones show searchable workshop cards. Desktop keeps its table.
 * Add and Edit open the shared dialog (a bottom sheet on the phone).
 *
 * Behaviour and wording are the classic screen's (SupplierListSection, retired): the list is the dealership's
 * (GET /api/suppliers); managerial users add, edit and delete (POST, PUT, DELETE /api/suppliers), and the server
 * enforces the same rule; everyone else on the dealership reads. A deleted supplier stays on the PDFs it is already on,
 * and a manager can restore it from Show deleted, as External dealers does with its archive (#1613).
 */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Archive from "lucide-react-native/icons/archive";
import Wrench from "lucide-react-native/icons/wrench";
import Trash from "lucide-react-native/icons/trash-2";
import Disc from "lucide-react-native/icons/disc-3";
import Spray from "lucide-react-native/icons/spray-can";

import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { useAuth, type User } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { TYPE } from "../fonts";
import { phone as p, PhoneCard } from "../Phone";
import { AddContact, DirectoryEmpty, DirectoryHead, DirectorySearch, d, mint } from "../PhoneDirectory";
import { NavIcon } from "../NavIcon";
import { Page, PageControls, PageHead } from "../Page";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { DTable, type Col } from "../Table";
import { Sheet } from "../Sheet";
import { C, HOME, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, Labelled } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { useScopeKey } from "../useScopeKey";
import { ReconManagement } from "../recon/management/Entry";

export type Supplier = { id: string; name: string; contact_name?: string | null; contact_phone?: string | null; categories: string[] };
type List = { suppliers?: Supplier[]; categories?: string[]; deleted: boolean };

/** Managerial users edit the list (the server's rule); an admin never edits it here (the classic screen's rule). */
export const canEditSuppliers = (u: User | null | undefined) => !!(u?.is_manager ?? u?.is_pricing_agent) && u?.role !== "admin";

const byName = (a: Supplier, b: Supplier) => a.name.localeCompare(b.name);
const EMPTY_FORM = { name: "", contact_name: "", contact_phone: "", categories: [] as string[] };

function Screen() {
  const { user } = useAuth();
  const desk = useDesk();
  const dialog = useDialog();
  const canEdit = canEditSuppliers(user);
  const [deleted, setDeleted] = useState(false); // the deleted ones, read only when a manager asks for them
  const { data: loaded, error, reload } = useScopedLoad<List>(async (signal) =>
    ({ ...await apiFetch("/api/suppliers" + (deleted ? "?deleted=true" : ""), { signal }), deleted }), { requestKey: String(deleted) });
  const data = loaded?.deleted === deleted ? loaded : null; // never the other list while this one loads
  // The list as loaded, with this screen's own adds, edits and deletes on top until the next load replaces it.
  const [list, setList] = useState<Supplier[] | null>(null);
  const [seen, setSeen] = useState<List | null>(null);
  if (data !== seen) { setSeen(data); setList(data ? data.suppliers ?? [] : null); }
  const categories = data?.categories ?? [];

  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Supplier | null>(null); // null: a new supplier
  const [form, setForm] = useState(EMPTY_FORM);
  const [nameError, setNameError] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const switchDeleted = () => { setDeleted(!deleted); setQuery(""); setCategory(null); };
  const [saving, setSaving] = useState(false);
  const flight = useRef(false);
  const deleting = useRef(new Set<string>()); // a supplier's delete runs once, however often it is pressed
  // An action belongs to the session it began in (src/context/authGeneration: a sign-in or out, another account, a
  // dealership switch) and to this screen (remounted per scope): checked again right before its request and before
  // anything it shows afterwards, so an old intent never runs or reports under a new session.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const begin = () => authGeneration();
  const still = (gen: number) => alive.current && gen === authGeneration();

  const openForm = (s: Supplier | null) => {
    setTarget(s);
    setForm(s ? { name: s.name, contact_name: s.contact_name || "", contact_phone: s.contact_phone || "", categories: s.categories || [] } : EMPTY_FORM);
    setNameError(undefined);
    setOpen(true);
  };
  const close = () => { if (!flight.current) setOpen(false); };
  const toggle = (c: string) => setForm((f) => ({ ...f, categories: f.categories.includes(c) ? f.categories.filter((x) => x !== c) : [...f.categories, c] }));

  const save = async () => {
    if (flight.current) return;
    const name = form.name.trim();
    if (!name) { setNameError("Enter the supplier's name before saving."); return; }
    const gen = begin();
    flight.current = true;
    setSaving(true);
    try {
      const payload = JSON.stringify({ name, contact_name: form.contact_name.trim() || null, contact_phone: form.contact_phone.trim() || null, categories: form.categories });
      const r = target
        ? await apiFetch(`/api/suppliers/${target.id}`, { method: "PUT", body: payload })
        : await apiFetch("/api/suppliers", { method: "POST", body: payload });
      if (!still(gen)) return; // the session or screen changed meanwhile: nothing shown, no reload
      const saved: Supplier = r.supplier;
      setList((prev) => [...(prev ?? []).filter((x) => x.id !== saved.id), saved].sort(byName));
      reload(); // and the server's list, which also drops a load started before the save
      toast.success(target ? "Supplier updated" : "Supplier added", `${saved?.name || name} is saved.`);
      flight.current = false;
      setOpen(false);
    } catch (e: any) {
      if (still(gen)) toast.error("Couldn't save the supplier", e);
    } finally {
      flight.current = false;
      if (alive.current) setSaving(false);
    }
  };

  const remove = async (s: Supplier) => {
    if (deleting.current.has(s.id)) return;
    deleting.current.add(s.id);
    const gen = begin(); // before the question: a yes given after a session change is not this session's yes
    try {
      const yes = await dialog.confirm({
        title: "Delete supplier?", confirmLabel: "Delete", destructive: true,
        message: `Remove "${s.name}" from your supplier list? You can restore it later. Suppliers already assigned to a valuation's recon lines stay on those PDFs.`,
      });
      if (!yes || !still(gen)) return;
      await apiFetch(`/api/suppliers/${s.id}`, { method: "DELETE" });
      if (!still(gen)) return;
      setList((prev) => (prev ?? []).filter((x) => x.id !== s.id));
      reload();
      toast.success("Supplier deleted", `${s.name} is no longer in your suppliers.`);
    } catch (e: any) {
      if (still(gen)) toast.error("Couldn't delete the supplier", e);
    } finally {
      deleting.current.delete(s.id);
    }
  };

  const restore = async (s: Supplier) => {
    if (deleting.current.has(s.id)) return;
    deleting.current.add(s.id);
    const gen = begin();
    try {
      await apiFetch(`/api/suppliers/${s.id}/restore`, { method: "POST" });
      if (!still(gen)) return;
      setList((prev) => (prev ?? []).filter((x) => x.id !== s.id));
      reload();
      toast.success("Supplier restored", `${s.name} is back in your suppliers.`);
    } catch (e: any) {
      if (still(gen)) toast.error("Couldn't restore the supplier", e);
    } finally {
      deleting.current.delete(s.id);
    }
  };

  const state = list == null ? (
    error ? (
      <Empty text="Couldn't load your suppliers." testID="suppliers-error">
        <Btn small label="Retry" onPress={reload} testID="suppliers-retry" />
      </Empty>
    ) : <Empty text="Loading your suppliers…" />
  ) : !list.length && deleted ? (
    !desk ? <DirectoryEmpty supplier title="No deleted suppliers" hint="Suppliers you delete will appear here." /> : <Empty text="No deleted suppliers." />
  ) : !list.length ? (
    <View testID="suppliers-empty">
      {!desk ? <DirectoryEmpty supplier title="No suppliers yet" hint={canEdit
        ? "Add your workshops to use them for quotes and repair invoices."
        : "Ask a manager to add your regular workshops."} /> :
        <Empty text={canEdit ? "No suppliers yet. Add your workshops to use them for quotes and repair invoices."
          : "No suppliers yet. Ask a managerial user at your dealership to add your regular workshops."} />}
    </View>
  ) : null;
  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter(supplier =>
    (!category || supplier.categories.includes(category)) &&
    (!q || [supplier.name, supplier.contact_name, supplier.contact_phone, ...supplier.categories].join(" ").toLowerCase().includes(q)));
  const columns: Col<Supplier>[] = [
    { key: "name", label: "Supplier", flex: 1.25, sortValue: supplier => supplier.name, render: supplier => supplier.name },
    { key: "service", label: "Categories of work", flex: 1.5, sortValue: supplier => supplier.categories.join(" ? "), render: supplier => supplier.categories.join(" · ") || "—" },
    { key: "contact", label: "Contact", sortValue: supplier => supplier.contact_name || supplier.contact_phone, render: supplier => [supplier.contact_name, supplier.contact_phone].filter(Boolean).join(" · ") || "—" },
    ...(canEdit ? [{ key: "act", label: "Actions", width: 151, align: "right" as const, render: (supplier: Supplier) => deleted ? (
      <Btn small label="Restore" onPress={() => { void restore(supplier); }} accessibilityLabel={`Restore ${supplier.name}`} testID={`supplier-restore-${supplier.id}`} />
    ) : (
      <View style={st.actions}>
        <Btn small label="Edit" onPress={() => openForm(supplier)} accessibilityLabel={`Edit ${supplier.name}`} testID={`supplier-edit-${supplier.id}`} />
        <Btn small kind="danger" label="Delete" onPress={() => { void remove(supplier); }} accessibilityLabel={`Delete ${supplier.name}`} testID={`supplier-delete-${supplier.id}`} />
      </View>
    ) }] : []),
  ];

  const header = <PageHead title="Recon suppliers"
        sub={canEdit
          ? "Shared across your dealership. Choose one when you add their quote under Recon costs, or record a repair invoice on a car after its deal."
          : "Your dealership's suppliers. Only managerial users can add, edit or remove them."}
        right={canEdit ? <View style={p.row}>
          <Btn small kind="link" label={deleted ? "Show active" : "Show deleted"} onPress={switchDeleted} testID="suppliers-deleted" />
          <ReconManagement />
          {!deleted ? <Btn small kind="primary" icon="plus" label="Add supplier" onPress={() => openForm(null)} testID="add-supplier-btn" /> : null}
        </View> : null}
        style={desk ? { maxWidth: 1100 } : null} />;
  return (
    <Page fit={desk} style={!desk && p.page} testID="suppliers-page">
      {desk ? (
        <>
          <PageControls>
            {header}
            <ListToolbar search={<ListSearch value={query} onChangeText={setQuery} placeholder="Search supplier, service or contact"
              accessibilityLabel="Search suppliers" testID="suppliers-search" />} filters={
              <Chips>
                <Chip label="All services" on={category == null} onPress={() => setCategory(null)} />
                {categories.map(name => <Chip key={name} label={name} on={category === name} onPress={() => setCategory(name)} />)}
              </Chips>
            } />
          </PageControls>
          <DTable label={deleted ? "Deleted suppliers" : "Recon suppliers"} testID="suppliers-list" columns={columns} rows={shown} rowKey={supplier => supplier.id}
            empty={list?.length ? <Empty text="No suppliers match these filters." /> : state} />
        </>
      ) : <>
        <DirectoryHead title="Recon suppliers" hint={canEdit ? "Shared across your dealership." :
          "Only managerial users can add, edit or remove them."} />
        {canEdit ? <ReconManagement /> : null}
        <View style={p.row}>
          <View style={[p.row, p.grow]}>
            <Text accessibilityRole="header" style={p.sub}>{deleted ? "Deleted suppliers" : "Suppliers"}</Text>
            {list ? <Text style={st.count}>{shown.length}</Text> : null}
          </View>
          {canEdit && !deleted ? <AddContact supplier onPress={() => openForm(null)} /> : null}
        </View>
        {list?.length ? <DirectorySearch value={query} change={setQuery} label="Search suppliers" testID="suppliers-search" /> : null}
        {category ? <Btn small kind="graphite" icon="x" label={category} accessibilityLabel="Clear service filter"
          style={{ alignSelf: "flex-start" }} onPress={() => setCategory(null)} /> : null}
        <View testID="suppliers-list" style={{ gap: 12 }}>
          {state ?? (!shown.length ? <DirectoryEmpty supplier title="No matching suppliers" hint="Try another name, contact or service.">
            <Btn small kind="graphite" label="Clear filters" onPress={() => { setQuery(""); setCategory(null); }} />
          </DirectoryEmpty> : shown.map(s => {
            const services = s.categories ?? [];
            const Icon = services.includes("Tyres") ? Disc : /paint|detailing/i.test(services[0] ?? "") ? Spray : Wrench;
            return <View key={s.id} testID={`supplier-row-${s.id}`}>
              <PhoneCard>
                <View style={p.row}>
                  <View style={d.avatar}><Icon size={23} color={mint} /></View>
                  <View style={[p.grow, { gap: 3 }]}>
                    <Text style={d.name}>{s.name}</Text>
                    {s.contact_name || s.contact_phone ? <Text selectable style={p.small}>
                      {[s.contact_name, s.contact_phone].filter(Boolean).join(" · ")}</Text> : null}
                  </View>
                </View>
                <View style={d.foot}>
                  <View style={[p.grow, st.tags]}>
                    {services.length ? services.map(c => <Pressable key={c} accessibilityRole="button" accessibilityLabel={`Filter by ${c}`}
                      accessibilityState={{ selected: category === c }} onPress={() => setCategory(category === c ? null : c)}
                      style={[st.service, category === c && { borderColor: mint }]}>
                      <Text style={[TYPE.textXs, { color: mint }]}>{c}</Text>
                    </Pressable>) : <Text style={p.meta}>No categories set</Text>}
                  </View>
                  {canEdit && deleted ? <Btn small kind="graphite" label="Restore" onPress={() => { void restore(s); }}
                    accessibilityLabel={`Restore ${s.name}`} testID={`supplier-restore-${s.id}`} /> : canEdit ? <>
                    <Btn small kind="graphite" label="Edit" icon="edit" iconColor={mint} onPress={() => openForm(s)}
                      accessibilityLabel={`Edit ${s.name}`} testID={`supplier-edit-${s.id}`} />
                    <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${s.name}`} testID={`supplier-delete-${s.id}`}
                      onPress={() => void remove(s)} style={({ pressed }) => [p.icon, pressed && { backgroundColor: C.wash }]}>
                      <Trash size={19} color={C.red} />
                    </Pressable>
                  </> : null}
                </View>
              </PhoneCard>
            </View>;
          }))}
        </View>
        {canEdit ? <Pressable accessibilityRole="button" testID="suppliers-deleted" onPress={switchDeleted}
          style={({ pressed }) => [p.row, st.archive, pressed && { backgroundColor: HOME.base }]}>
          {deleted ? <NavIcon name="back" color={mint} size={18} /> : <Archive color={mint} size={18} />}
          <Text style={[p.label, p.grow]}>{deleted ? "Show active" : "Show deleted"}</Text>
          {deleted ? null : <NavIcon name="chevron" color={HOME.hint} size={17} />}
        </Pressable> : null}
        {canEdit && !deleted && list?.length ? <View style={[p.row, { alignItems: "flex-start" }]}>
          <NavIcon name="info" color={HOME.hint} size={16} />
          <Text style={[p.meta, p.grow]}>Choose a supplier when you add their quote under Recon costs, or record a repair invoice on a car after its deal.</Text>
        </View> : null}
      </>}
      <Sheet accent={desk ? undefined : mint} open={open} onClose={close} title={target ? "Edit supplier" : "Add supplier"} testID="supplier-form"
        actions={(
          <>
            <Btn kind={desk ? "primary" : "success"} style={!desk && p.primary} block={!desk} label={saving ? "Saving…" : target ? "Save changes" : "Add supplier"} onPress={() => { void save(); }}
              disabled={saving} testID="supplier-save" />
            <Btn label="Cancel" block={!desk} onPress={close} disabled={saving} testID="supplier-cancel" />
          </>
        )}>
        <View style={st.form}>
          <Labelled label="Supplier name" error={nameError}>
            <Field value={form.name} onChangeText={(v) => { setForm((f) => ({ ...f, name: v })); setNameError(undefined); }}
              placeholder="e.g. Fourways Windscreens" maxLength={120} testID="supplier-name-input" />
          </Labelled>
          <View style={desk ? st.two : st.one}>
            <Labelled label="Contact name" style={desk ? { flex: 1 } : null}>
              <Field value={form.contact_name} onChangeText={(v) => setForm((f) => ({ ...f, contact_name: v }))} placeholder="Person to speak to"
                maxLength={120} testID="supplier-contact-name-input" />
            </Labelled>
            <Labelled label="Contact number" style={desk ? { flex: 1 } : null}>
              <Field value={form.contact_phone} onChangeText={(v) => setForm((f) => ({ ...f, contact_phone: v }))} placeholder="e.g. 082 555 1234"
                keyboardType="phone-pad" maxLength={40} testID="supplier-contact-phone-input" />
            </Labelled>
          </View>
          <Labelled label="Categories of work" hint="Select every reconditioning category this supplier can cover.">
            <View role="group" accessibilityLabel="Categories of work">
              <Chips>
                {categories.map((c) => <Chip key={c} label={c} on={form.categories.includes(c)} onPress={() => toggle(c)} testID={`supplier-cat-${c}`} />)}
              </Chips>
            </View>
          </Labelled>
        </View>
      </Sheet>
    </Page>
  );
}

/** Keyed by user and acting dealership: a change drops the open form and the old list. */
export function SuppliersRedesign() {
  return <Screen key={useScopeKey()} />;
}

const st = StyleSheet.create({
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  count: { ...TYPE.textSm, color: mint, paddingHorizontal: 8, borderRadius: 8, backgroundColor: C.greenTint, overflow: "hidden" },
  service: { maxWidth: "100%", minHeight: 40, justifyContent: "center", paddingHorizontal: 8, backgroundColor: C.greenTint,
    borderRadius: 9, borderWidth: 1, borderColor: "transparent" },
  actions: { flexDirection: "row", gap: 8, flexShrink: 0 },
  archive: { minHeight: 52, paddingHorizontal: 14, borderWidth: 1, borderColor: HOME.edge, borderRadius: 13, backgroundColor: HOME.panel },
  form: { gap: 14, marginTop: 8, marginBottom: 4 },
  two: { flexDirection: "row", gap: 12 },
  one: { gap: 14 },
});
