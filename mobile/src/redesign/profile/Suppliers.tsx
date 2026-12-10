/**
 * Recon suppliers (#627): the dealership's own workshops (windscreens, tyres, panel beating...), assigned to a
 * reconditioning line once a deal is done so the Reconditioning Sheet shows who does the work. The prototype has no
 * such screen, so it is built like Profile's list sections (app.js vProfile `.panel` with `.rows`): the page title,
 * then one block of rows, each with Edit and Delete. Add and Edit open the shared dialog (a bottom sheet on the phone).
 *
 * Behaviour and wording are the classic screen's (SupplierListSection, retired): the list is the dealership's
 * (GET /api/suppliers); managerial users add, edit and delete (POST, PUT, DELETE /api/suppliers), and the server
 * enforces the same rule; everyone else on the dealership reads. A deleted supplier stays on the PDFs it is already on.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { useAuth, type User } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { body, TYPE } from "../fonts";
import { Page, PageControls, PageHead } from "../Page";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { DTable, type Col } from "../Table";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, Labelled, Panel, Row, Rows, Tag } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { useScopeKey } from "../useScopeKey";

export type Supplier = { id: string; name: string; contact_name?: string | null; contact_phone?: string | null; categories: string[] };
type List = { suppliers?: Supplier[]; categories?: string[] };

/** Managerial users edit the list (the server's rule); an admin never edits it here (the classic screen's rule). */
export const canEditSuppliers = (u: User | null | undefined) => !!(u?.is_manager ?? u?.is_pricing_agent) && u?.role !== "admin";

const byName = (a: Supplier, b: Supplier) => a.name.localeCompare(b.name);
const EMPTY_FORM = { name: "", contact_name: "", contact_phone: "", categories: [] as string[] };

function Screen() {
  const { user } = useAuth();
  const desk = useDesk();
  const dialog = useDialog();
  const canEdit = canEditSuppliers(user);
  const { data, error, reload } = useScopedLoad<List>((signal) => apiFetch("/api/suppliers", { signal }));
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
        message: `Remove "${s.name}" from your supplier list? Suppliers already assigned to a submission's recon lines stay on those PDFs.`,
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

  const rows = list ?? [];
  const content = list == null ? (
    error ? (
      <Empty text="Couldn't load your suppliers." testID="suppliers-error">
        <Btn small label="Retry" onPress={reload} testID="suppliers-retry" />
      </Empty>
    ) : <Empty text="Loading your suppliers…" />
  ) : !rows.length ? (
    <Empty testID="suppliers-empty" text={canEdit
      ? "No suppliers yet. Add your workshops so you can assign them per recon line on future deals."
      : "No suppliers yet. Ask a managerial user at your dealership to add your regular workshops."} />
  ) : (
    <Rows>
      {rows.map((s) => (
        <Row key={s.id} testID={`supplier-row-${s.id}`}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{s.name}</Text>
            {s.contact_name || s.contact_phone ? (
              <Text style={[TYPE.textSm, { color: C.sand }]}>{[s.contact_name, s.contact_phone].filter(Boolean).join(" · ")}</Text>
            ) : null}
            {s.categories?.length ? (
              <View style={st.tags}>{s.categories.map((c) => <Tag key={c} label={c} tone="dim" />)}</View>
            ) : <Text style={[TYPE.textSm, { color: C.sand }]}>No categories set</Text>}
          </View>
          {canEdit ? (
            <View style={st.actions}>
              <Btn small label="Edit" onPress={() => openForm(s)} accessibilityLabel={`Edit ${s.name}`} testID={`supplier-edit-${s.id}`} />
              <Btn small kind="danger" label="Delete" onPress={() => { void remove(s); }} accessibilityLabel={`Delete ${s.name}`} testID={`supplier-delete-${s.id}`} />
            </View>
          ) : null}
        </Row>
      ))}
    </Rows>
  );

  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter(supplier =>
    (!category || supplier.categories.includes(category)) &&
    (!q || [supplier.name, supplier.contact_name, supplier.contact_phone, ...supplier.categories].join(" ").toLowerCase().includes(q)));
  const columns: Col<Supplier>[] = [
    { key: "name", label: "Supplier", flex: 1.25, sortValue: supplier => supplier.name, render: supplier => supplier.name },
    { key: "service", label: "Categories of work", flex: 1.5, sortValue: supplier => supplier.categories.join(" ? "), render: supplier => supplier.categories.join(" · ") || "—" },
    { key: "contact", label: "Contact", sortValue: supplier => supplier.contact_name || supplier.contact_phone, render: supplier => [supplier.contact_name, supplier.contact_phone].filter(Boolean).join(" · ") || "—" },
    ...(canEdit ? [{ key: "act", label: "Actions", width: 151, align: "right" as const, render: (supplier: Supplier) => (
      <View style={st.actions}>
        <Btn small label="Edit" onPress={() => openForm(supplier)} accessibilityLabel={`Edit ${supplier.name}`} testID={`supplier-edit-${supplier.id}`} />
        <Btn small kind="danger" label="Delete" onPress={() => { void remove(supplier); }} accessibilityLabel={`Delete ${supplier.name}`} testID={`supplier-delete-${supplier.id}`} />
      </View>
    ) }] : []),
  ];

  const header = <PageHead title="Recon suppliers"
        sub={canEdit
          ? "Shared across your dealership. Assign one to each reconditioning line after a deal is done: the printed Reconditioning Sheet shows who's doing the work."
          : "Your dealership's suppliers. Only managerial users can add, edit or remove them."}
        right={canEdit ? <Btn small kind="primary" icon="plus" label="Add supplier" onPress={() => openForm(null)} testID="add-supplier-btn" /> : null}
        style={desk ? { maxWidth: 1100 } : null} />;
  return (
    <Page fit={desk} testID="suppliers-page">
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
          <DTable label="Recon suppliers" testID="suppliers-list" columns={columns} rows={shown} rowKey={supplier => supplier.id}
            empty={list?.length ? <Empty text="No suppliers match these filters." /> : content} />
        </>
      ) : <>{header}<Panel title={list?.length ? `Suppliers · ${list.length}` : "Suppliers"} testID="suppliers-list">{content}</Panel></>}
      <Sheet open={open} onClose={close} title={target ? "Edit supplier" : "Add supplier"} testID="supplier-form"
        actions={(
          <>
            <Btn kind="primary" block={!desk} label={saving ? "Saving…" : target ? "Save changes" : "Add supplier"} onPress={() => { void save(); }}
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
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  actions: { flexDirection: "row", gap: 8, flexShrink: 0 },
  form: { gap: 14, marginTop: 8, marginBottom: 4 },
  two: { flexDirection: "row", gap: 12 },
  one: { gap: 14 },
});
