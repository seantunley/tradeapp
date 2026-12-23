import React, { useCallback, useMemo, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  Platform,
} from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { useCockpitColors } from "@/src/theme/cockpit";
import Car from "lucide-react-native/icons/car";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Search from "lucide-react-native/icons/search";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import { AdminPage, Badge, Button, Card, EmptyState, PageHeader, Tabs } from "@/src/features/admin-shell/ui";

type CatalogueModel = {
  name: string;
  enabled: boolean;
  submission_count: number;
};

type CatalogueMake = {
  name: string;
  enabled: boolean;
  submission_count: number;
  model_count: number;
  models: CatalogueModel[];
};

type CataloguePayload = {
  makes: CatalogueMake[];
  total_makes: number;
  enabled_makes: number;
};

/** One switch: a whole make, or one model of it. */
type Change = { make: string; model?: string; enabled: boolean };

function applied(data: CataloguePayload, changes: Change[]): CataloguePayload {
  const makes = data.makes.map((mk) => {
    const mine = changes.filter((c) => c.make === mk.name);
    if (!mine.length) return mk;
    const models = new Map(mine.filter((c) => c.model !== undefined).map((c) => [c.model, c.enabled]));
    return {
      ...mk,
      enabled: mine.find((c) => c.model === undefined)?.enabled ?? mk.enabled,
      models: mk.models.map((md) => (models.has(md.name) ? { ...md, enabled: models.get(md.name)! } : md)),
    };
  });
  return { ...data, makes, enabled_makes: makes.filter((m) => m.enabled).length };
}

/** What the server says is hidden after a save. */
type Hidden = { disabled_makes: string[]; disabled_models: Record<string, string[]> };

function withHidden(data: CataloguePayload, hidden: Hidden): CataloguePayload {
  const makes = data.makes.map((mk) => ({
    ...mk,
    enabled: !hidden.disabled_makes.includes(mk.name),
    models: mk.models.map((md) => ({ ...md, enabled: !hidden.disabled_models[mk.name]?.includes(md.name) })),
  }));
  return { ...data, makes, enabled_makes: makes.filter((m) => m.enabled).length };
}

/** What "Hide these" and "Offer these" change: exactly what the list shows. A search that matched a make's models, not
 * its name, switches those models only (#1499). `makes` and `models` name what changes, for the question. */
function bulkChanges(listed: CatalogueMake[], q: string, enabled: boolean) {
  const changes: Change[] = [], makes: string[] = [], models: string[] = [];
  for (const mk of listed) {
    const wrong = mk.models.filter((md) => md.enabled !== enabled);
    const matched = (md: CatalogueModel) => md.name.toLowerCase().includes(q);
    if (!q || mk.name.toLowerCase().includes(q)) {
      if (mk.enabled !== enabled) {
        changes.push({ make: mk.name, enabled });
        makes.push(mk.name);
      }
      if (enabled) changes.push(...wrong.map((md) => ({ make: mk.name, model: md.name, enabled })));
      if (enabled && mk.enabled) models.push(...wrong.map((md) => `${mk.name} ${md.name}`));
    } else if (mk.enabled) {
      changes.push(...wrong.filter(matched).map((md) => ({ make: mk.name, model: md.name, enabled })));
      models.push(...wrong.filter(matched).map((md) => `${mk.name} ${md.name}`));
    } else if (enabled) {
      // The whole make is hidden, its models with it. Offering some of them switches the make on with only those.
      changes.push({ make: mk.name, enabled }, ...mk.models.filter((md) => md.enabled !== matched(md))
        .map((md) => ({ make: mk.name, model: md.name, enabled: matched(md) })));
      models.push(...mk.models.filter(matched).map((md) => `${mk.name} ${md.name}`));
    }
  }
  return { changes, makes, models };
}

/** The question before a bulk change: how many makes and models, and the first few by name. */
function bulkQuestion({ makes, models }: ReturnType<typeof bulkChanges>, enabled: boolean, everything: boolean) {
  const names = [...makes, ...models];
  const count = [makes.length && `${makes.length} make${makes.length === 1 ? "" : "s"}`,
    models.length && `${models.length} model${models.length === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
  const verb = enabled ? "Offer" : "Hide";
  return {
    title: everything ? `${verb} every make?` : `${verb} ${count}?`,
    message: (everything ? "" : names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "") + ". ")
      + (enabled ? "Every dealer can pick them when submitting a car."
        : "Dealers can no longer pick them when submitting a car. Cars already submitted stay as they are."),
    confirmLabel: verb,
    destructive: !enabled,
  };
}

// -----------------------------------------------------------------------------
// Batch C3b — Web admin cockpit charcoal palette.
//
// This screen is only imported from WebAdminDashboard (no native route),
// but uses the C2 Platform.OS === "web" COCKPIT_PALETTE ternary idiom for
// codebase consistency. COCKPIT_PALETTE adds a `surface` key (not on the
// Palette type) because this file reads colors.card for several
// backgrounds (search box, bulk CTAs, make cards, chips).


/**
 * AdminCatalogueScreen — "Make Catalogue" tab under Web Admin Dashboard.
 *
 * The admin sees every make + model from the Kredo flatfile and can
 * toggle visibility for the dealer submission dropdown. Storage is
 * inverted (disabled sets) on the backend so an empty saved state
 * means "everything visible" — matches historical behaviour before
 * this feature shipped.
 *
 * UX rules:
 *  - Search filter narrows makes AND their models
 *  - Expanding a make row loads the inline model checklist
 *  - Bulk actions: Offer or hide what the list shows, asked first
 *  - Every tick is saved at once, one save after another
 *  - Warning icon on makes with live submissions
 */
export default function AdminCatalogueScreen() {
  const _themeColors = useCockpitColors();
  // Platform-gated palette (idiom identical to Batch C2a/C2b/C3a):
  // web admin cockpit renders on charcoal; native keeps the theme palette.
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const dlg = useDialog();
  const [refreshing, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CataloguePayload | null>(null);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const request = useCallback(async () => (await apiFetch("/api/admin/makes-catalogue")) as CataloguePayload, []);
  const fail = useCallback((e: any) => setError(e?.message || "Failed to load catalogue"), []);
  const opening = useLoadOnOpen(request, { apply: setData, fail });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await request());
    } catch (e: any) {
      fail(e);
    } finally {
      setLoading(false);
    }
  }, [request, fail]);
  const loading = refreshing || opening;

  /**
   * Save what was switched, one save at a time and in the order it was pressed (#1499). The page then shows what the
   * last answer says is hidden, another admin's changes too. `nextData` is the catalogue after the switch: the complete
   * sets go along for a server that doesn't take `changes` yet.
   */
  const saves = useRef({ queue: Promise.resolve(), waiting: 0, failed: false });
  const persist = (changes: Change[], nextData: CataloguePayload) => {
    const disabled_makes: string[] = [];
    const disabled_models: Record<string, string[]> = {};
    for (const mk of nextData.makes) {
      if (!mk.enabled) disabled_makes.push(mk.name);
      const disabledModelNames = mk.models.filter((m) => !m.enabled).map((m) => m.name);
      if (disabledModelNames.length > 0) {
        disabled_models[mk.name] = disabledModelNames;
      }
    }
    const s = saves.current;
    s.waiting++;
    setSaving(true);
    s.queue = s.queue.then(async () => {
      let hidden: Hidden | undefined;
      try {
        hidden = await apiFetch("/api/admin/makes-catalogue", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ changes, disabled_makes, disabled_models }),
        });
      } catch (e: any) {
        s.failed = true;
        toast.error("Couldn't save the catalogue", e);
      }
      if (--s.waiting) return; // the next one says how it ends
      setSaving(false);
      const failed = s.failed;
      s.failed = false;
      if (failed) { void load(); return; } // roll back the optimistic view
      toast.success("Catalogue saved", "Dealers now see only the makes and models switched on.");
      if (hidden?.disabled_makes) setData((d) => d && withHidden(d, hidden));
    });
  };

  const change = (changes: Change[]) => {
    if (!data) return;
    const next = applied(data, changes);
    setData(next);
    persist(changes, next);
  };
  const toggleMake = (mk: CatalogueMake) => change([{ make: mk.name, enabled: !mk.enabled }]);
  const toggleModel = (makeName: string, md: CatalogueModel) =>
    change([{ make: makeName, model: md.name, enabled: !md.enabled }]);

  const toggleExpanded = (name: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const [show, setShow] = useState<"all" | "hidden" | "offered">("all");
  // A make counts as hidden when the make itself, or any of its models, is switched off.
  const isHidden = (mk: { enabled: boolean; models: { enabled: boolean }[] }) => !mk.enabled || mk.models.some((m) => !m.enabled);
  const hiddenCount = useMemo(() => (data?.makes ?? []).filter(isHidden).length, [data]);
  const filteredMakes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.makes ?? []).filter((mk) => {
      if (show === "hidden" && !isHidden(mk)) return false;
      if (show === "offered" && !mk.enabled) return false;
      if (!q) return true;
      if (mk.name.toLowerCase().includes(q)) return true;
      return mk.models.some((md) => md.name.toLowerCase().includes(q));
    });
  }, [data, search, show]);

  const setAllInFilter = async (enabled: boolean) => {
    const bulk = bulkChanges(filteredMakes, search.trim().toLowerCase(), enabled);
    if (!bulk.changes.length) {
      toast.info("Nothing to change", enabled ? "Dealers can already pick everything listed here." : "Everything listed here is already hidden.");
      return;
    }
    if (await dlg.confirm(bulkQuestion(bulk, enabled, !search.trim() && show === "all"))) change(bulk.changes);
  };

  if (loading) {
    return (
      <View style={styles.centre}>
        <TradeAppLoading color={colors.primary} />
        <Text style={styles.centreText}>Loading catalogue…</Text>
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.centre}>
        <Ionicons name="alert-circle" size={32} color={colors.danger} />
        <Text style={styles.centreText}>{error}</Text>
        <TouchableOpacity onPress={load} style={styles.retryBtn}>
          <Text style={styles.retryBtnText}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (!data) return null;

  return (
    <AdminPage testID="admin-catalogue">
      <PageHeader
        title="Make catalogue"
        description={`${data.enabled_makes ?? 0} of ${data.total_makes ?? 0} makes are offered to dealers when they submit a car. Switch a make or model off to remove it from their list.`}
        actions={
          <>
            {saving ? <Badge label="Saving" tone="info" /> : null}
            <Button testID="catalogue-select-all" icon={Eye} label={search || show !== "all" ? "Offer these" : "Offer all"} onPress={() => setAllInFilter(true)} />
            <Button testID="catalogue-deselect-all" icon={EyeOff} label={search || show !== "all" ? "Hide these" : "Hide all"} variant="danger" onPress={() => setAllInFilter(false)} />
          </>
        }
      />
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 280 }}>
          <Tabs
            label="Which makes"
            value={show}
            onChange={setShow}
            options={[
              { value: "all", label: "All makes", count: data.total_makes ?? 0, testID: "catalogue-show-all" },
              { value: "hidden", label: "Hidden", count: hiddenCount, testID: "catalogue-show-hidden" },
              { value: "offered", label: "Offered", count: data.enabled_makes ?? 0, testID: "catalogue-show-offered" },
            ]}
          />
        </View>
        <View style={[styles.searchBox, { width: 320, marginBottom: 16 }]}>
          <Search size={16} strokeWidth={1.75} color={colors.textSecondary} />
          <TextInput
            testID="catalogue-search"
            accessibilityLabel="Search makes or models"
            value={search}
            onChangeText={setSearch}
            placeholder="Search makes or models"
            placeholderTextColor={colors.textDisabled}
            style={styles.searchInput}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {search.length > 0 && (
            <TouchableOpacity onPress={() => setSearch("")} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={16} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Make list */}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 48 }}>
        {filteredMakes.length === 0 ? (
          <EmptyState
            icon={Car}
            title={show === "hidden" && !search ? "Nothing is hidden" : "No makes match"}
            detail={show === "hidden" && !search ? "Every make and model is offered to dealers." : "Try another name, or switch to All makes."}
          />
        ) : (
          filteredMakes.map((mk) => {
            const isExpanded = expanded.has(mk.name);
            const enabledModelCount = mk.models.filter((m) => m.enabled).length;
            const q = search.trim().toLowerCase();
            const visibleModels = q
              ? mk.models.filter(
                  (md) =>
                    mk.name.toLowerCase().includes(q) ||
                    md.name.toLowerCase().includes(q)
                )
              : mk.models;
            return (
              <View key={mk.name} style={styles.makeCard}>
                {/* Row header */}
                <View style={styles.makeRow}>
                  <TouchableOpacity
                    testID={`catalogue-make-toggle-${mk.name}`}
                    onPress={() => toggleMake(mk)}
                    style={styles.checkboxTap}
                    hitSlop={8}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        mk.enabled && styles.checkboxOn,
                      ]}
                    >
                      {mk.enabled && (
                        <Ionicons name="checkmark" size={14} color={Platform.OS === "web" ? colors.onPrimary : "#fff"} />
                      )}
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => toggleExpanded(mk.name)}
                    style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}
                  >
                    <Text
                      style={[
                        styles.makeName,
                        !mk.enabled && { color: colors.textDisabled, textDecorationLine: "line-through" },
                      ]}
                    >
                      {mk.name}
                    </Text>
                    <Text style={styles.modelCount}>
                      {enabledModelCount}/{mk.model_count} models
                    </Text>
                    {mk.submission_count > 0 && (
                      <View style={styles.subsChip}>
                        <Ionicons name="documents" size={10} color={colors.textSecondary} />
                        <Text style={styles.subsChipText}>{mk.submission_count} live</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => toggleExpanded(mk.name)} hitSlop={8}>
                    <Ionicons
                      name={isExpanded ? "chevron-up" : "chevron-down"}
                      size={18}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                </View>

                {/* Model list */}
                {isExpanded && (
                  <View style={styles.modelList}>
                    {visibleModels.length === 0 ? (
                      <Text style={styles.emptyModelText}>No matching models.</Text>
                    ) : (
                      visibleModels.map((md) => (
                        <TouchableOpacity
                          key={md.name}
                          testID={`catalogue-model-toggle-${mk.name}-${md.name}`}
                          onPress={() => toggleModel(mk.name, md)}
                          style={styles.modelRow}
                          hitSlop={4}
                        >
                          <View
                            style={[
                              styles.checkbox,
                              styles.checkboxSm,
                              md.enabled && mk.enabled && styles.checkboxOn,
                              !mk.enabled && styles.checkboxDisabled,
                            ]}
                          >
                            {md.enabled && mk.enabled && (
                              <Ionicons name="checkmark" size={11} color={Platform.OS === "web" ? colors.onPrimary : "#fff"} />
                            )}
                          </View>
                          <Text
                            style={[
                              styles.modelName,
                              (!md.enabled || !mk.enabled) && {
                                color: colors.textDisabled,
                                textDecorationLine: "line-through",
                              },
                            ]}
                          >
                            {md.name}
                          </Text>
                          {md.submission_count > 0 && (
                            <Text style={styles.modelSubs}>
                              {md.submission_count}
                            </Text>
                          )}
                        </TouchableOpacity>
                      ))
                    )}
                  </View>
                )}
              </View>
            );
          })
        )}

        <View style={{ height: spacing.xl }} />
        <Card style={{ marginTop: 24 }} title="Vehicle reference data" description="Upload the latest Kredo flat file to refresh makes, models and M&M codes.">
          <FlatfileUploader onDone={load} colors={colors} />
        </Card>
      </ScrollView>
    </AdminPage>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bg },
    centre: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      gap: spacing.md,
      padding: spacing.lg,
    },
    centreText: { color: colors.textSecondary, fontSize: 13, textAlign: "center" },
    retryBtn: {
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: radius.sm,
      backgroundColor: colors.primary,
    },
    retryBtnText: { color: colors.onPrimary, fontWeight: "800" },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
    },
    title: { fontSize: 20, fontWeight: "900", color: colors.text },
    subtitle: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    savingChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.sm,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    savingText: { color: colors.textSecondary, fontSize: 11, fontWeight: "700" },
    controls: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingBottom: spacing.sm,
      flexWrap: "wrap" as const,
    },
    searchBox: {
      flex: 1,
      minWidth: 200,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: Platform.OS === "web" ? 8 : 6,
      borderRadius: radius.sm,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    searchInput: {
      flex: 1,
      color: colors.text,
      fontSize: 13,
      ...(Platform.OS === "web" ? ({ outlineStyle: "none" as any } as any) : {}),
    },
    bulkBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.sm,
      borderWidth: 1,
      backgroundColor: colors.card,
    },
    bulkBtnText: { fontSize: 11, fontWeight: "800" },
    makeCard: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.sm,
      backgroundColor: colors.card,
      marginBottom: 8,
    },
    makeRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    checkboxTap: { padding: 2 },
    checkbox: {
      width: 20,
      height: 20,
      borderRadius: 4,
      borderWidth: 1.5,
      borderColor: colors.border,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: colors.bg,
    },
    checkboxSm: { width: 16, height: 16, borderRadius: 3 },
    checkboxOn: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    checkboxDisabled: { opacity: 0.45 },
    makeName: { fontSize: 14, fontWeight: "800", color: colors.text },
    modelCount: {
      fontSize: 11,
      fontWeight: "700",
      color: colors.textSecondary,
      backgroundColor: colors.bg,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
    },
    subsChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
      backgroundColor: colors.bg,
      borderWidth: 1,
      borderColor: colors.border,
    },
    subsChipText: { fontSize: 10, fontWeight: "700", color: colors.textSecondary },
    modelList: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      padding: 10,
      paddingLeft: 42,
      gap: 6,
    },
    modelRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingVertical: 4,
    },
    modelName: { flex: 1, color: colors.text, fontSize: 13, fontWeight: "600" },
    modelSubs: {
      fontSize: 10,
      color: colors.textSecondary,
      fontWeight: "700",
      minWidth: 20,
      textAlign: "right",
    },
    emptyModelText: { color: colors.textSecondary, fontSize: 12, fontStyle: "italic" },
  });
