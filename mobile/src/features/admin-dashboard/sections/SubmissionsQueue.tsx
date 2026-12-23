import React from "react";
import { Image, ScrollView, TextInput, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import Car from "lucide-react-native/icons/car";
import Download from "lucide-react-native/icons/download";
import Search from "lucide-react-native/icons/search";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import type { Submission } from "@/src/features/admin-dashboard/types";
import { Badge, Button, Card, ICON_STROKE, PageHeader, Table, Tabs, formatRand, useAdminUi, type Column } from "@/src/features/admin-shell/ui";
import { QueuePhoto } from "@/src/features/admin-shell/QueuePhoto";
import { dayMonth } from "@/src/redesign/format";
import { endScroll } from "@/src/redesign/ScrollRegion";
import {
  QUEUE_TABS, QUEUE_WINDOW, coversCell, currentTrade, emptyText, feedCell, outcomeBadge, rowCar, rowDealership, rowPerson,
} from "@/src/features/admin-dashboard/queue";

/**
 * Admin Submissions (#1126): every car dealers have loaded, by its real state (in the live feed, no outcome yet, deal
 * done, no deal, archived, or needing attention), as the approved mockup draws it
 * (docs/design/admin-submissions-mockups/queue-1440x900.webp). A row opens the car page. TradeAPP does not price
 * cars (#331), so nothing here waits for a price.
 */
export function SubmissionsQueue({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { loading, setSelectedId, search, setSearch, queueState, setQueueState, counts, countsReady, countsTruncated, filtered, pages, exportCsv } = screen;
  const small = { color: c.textSecondary, fontSize: 13 };
  const strong = { color: c.text, fontSize: 14, fontWeight: "600" as const };
  const columns: Column<Submission>[] = [
    {
      key: "car", label: "Car", flex: 2.4, render: (s) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0, alignSelf: "stretch" }}>
          <QueuePhoto car={s} style={{ width: 54, height: 38, borderRadius: 6, overflow: "hidden", backgroundColor: c.cardElev,
            alignItems: "center", justifyContent: "center" }}>
            {(uri) => uri ? <Image source={{ uri }} style={{ width: 54, height: 38 }} resizeMode="cover" />
              : <Car size={18} strokeWidth={ICON_STROKE} color={c.textDisabled} />}
          </QueuePhoto>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={2} style={strong}>{rowCar(s)}</Text>
            {s.derivative_name ? <Text numberOfLines={2} style={small}>{s.derivative_name}</Text> : null}
            {s.unseen ? <View style={{ alignSelf: "flex-start", marginTop: 2 }}><Badge label="Not seen in person" tone="danger" /></View> : null}
          </View>
        </View>
      ),
    },
    {
      key: "ref", label: "Reference · loaded", width: 100, render: (s) => (
        <View style={{ gap: 2 }}>
          <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>{s.reference || "—"}</Text>
          <Text style={small}>{dayMonth(s.submitted_at || s.created_at)}</Text>
        </View>
      ),
    },
    {
      key: "dealer", label: "Dealer", flex: 1, render: (s) => (
        <View style={{ gap: 2, minWidth: 0, alignSelf: "stretch" }}>
          <Text numberOfLines={2} style={{ color: c.text, fontSize: 14 }}>{rowPerson(s) || "Not recorded"}</Text>
          {rowDealership(s) ? <Text numberOfLines={2} style={small}>{rowDealership(s)}</Text> : null}
        </View>
      ),
    },
    {
      key: "feed", label: "Open for covers", width: 116, render: (s) => {
        const f = feedCell(s);
        return f.live ? <Badge label={f.label} tone="info" /> : <Text style={{ color: c.textSecondary, fontSize: 14 }}>{f.label}</Text>;
      },
    },
    {
      key: "covers", label: "Covers · highest", width: 118, render: (s) => (
        <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>{coversCell(s, (n) => formatRand(n).replace(/ /g, "\u00a0"))}</Text>
      ),
    },
    {
      key: "tu", label: "TransUnion trade", width: 136, align: "right", render: (s) => (
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          {currentTrade(s) != null
            ? <Text style={{ color: c.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>{formatRand(currentTrade(s))}</Text>
            : <Badge label="No TransUnion value" tone="warn" />}
          {s.attention && s.status === "declined" ? <Badge label="Check valuation" tone="warn" /> : null}
        </View>
      ),
    },
    {
      key: "outcome", label: "Outcome", width: 176, render: (s) => {
        const o = outcomeBadge(s);
        return <Badge label={o.label} tone={o.tone} />;
      },
    },
  ];
  const total = counts[queueState];
  return (
    <ScrollView {...endScroll(pages.onEnd)} style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ padding: 32, paddingBottom: 56, gap: 20 }} testID="admin-queue">
      <PageHeader title="Submissions" description="Every car dealers have loaded, newest first. Open one to see all of its information."
        actions={<Button testID="admin-export-csv" icon={Download} label="Export CSV" onPress={exportCsv} />} />
      <Tabs label="Submission state" value={queueState} onChange={(v) => { setQueueState(v); }}
        options={QUEUE_TABS.map((t) => ({ value: t.value, label: t.label, count: countsReady ? counts[t.value] : undefined,
          testID: `admin-filter-${t.value}` }))} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 40, maxWidth: 420, paddingHorizontal: 12,
        borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg }}>
        <Search size={16} strokeWidth={ICON_STROKE} color={c.textSecondary} />
        <TextInput testID="admin-search-input" accessibilityLabel="Search submissions"
          style={{ flex: 1, color: c.text, fontSize: 14, outlineStyle: "none" } as never}
          value={search} onChangeText={setSearch} placeholder="Search reference, VIN, registration, car or dealer"
          placeholderTextColor={c.textDisabled} />
      </View>
      {loading ? (
        <TradeAppLoading style={{ marginTop: 40 }} color={c.textSecondary} />
      ) : screen.listError ? (
        <Card>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text style={{ flex: 1, color: c.text }}>Couldn’t load submissions.</Text>
            <Button label="Retry" onPress={screen.loadList} testID="admin-queue-retry" />
          </View>
        </Card>
      ) : filtered.length === 0 && !pages.more ? (
        <Card>
          <Text testID="admin-queue-empty" style={{ color: c.textSecondary, fontSize: 14, lineHeight: 20 }}>
            {emptyText(queueState, search, countsTruncated)}
          </Text>
        </Card>
      ) : (
        <>
          <Card flush>
            <Table columns={columns} rows={filtered} rowKey={(s) => s.id} sort={null} onSort={() => {}}
              onRowPress={(s) => setSelectedId(s.id)} rowTestID={(s) => `admin-row-${s.id}`} />
          </Card>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <Text style={small} testID="admin-queue-showing">
              {(search ? `${filtered.length} found` : `Showing ${filtered.length} of ${Math.max(total, filtered.length)}`)
                + (countsTruncated ? `. Counts${search ? " and search" : ""} cover ${QUEUE_WINDOW} only.` : "")}
            </Text>
            {pages.more ? <Button label={pages.moreLabel === "Load more vehicles" ? "Show more" : pages.moreLabel}
              onPress={pages.more} testID="admin-queue-more" /> : null}
          </View>
        </>
      )}
    </ScrollView>
  );
}
