import { Text, View } from "react-native";
import FileX from "lucide-react-native/icons/file-x";
import { Badge, Button, Card, EmptyState, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { Cols, Muted, Plain, Rows, Strong, type Column } from "./parts";
import { documentOpen, fullTime, shortTime, type CarRecords } from "./model";
import type { Lazy } from "./useLazyRead";

type Doc = CarRecords["documents"][number];

/** Documents: the Trust Report copies kept for the car, what was charged for it, and the links shared from it. */
export function DocumentsTab({ carId, records }: { carId: string; records: Lazy<CarRecords> }) {
  const { c } = useAdminUi();
  const { opening, open } = useAdminPdfOpener(carId);
  if (records.loading) return <Muted>Loading the car's documents…</Muted>;
  if (records.failed || !records.value) {
    return <Card><EmptyState icon={FileX} title="Not available yet" detail="This car's documents, charges and shared links could not be read just now." /></Card>;
  }
  const { documents, charges, shares } = records.value;
  const columns: Column<Doc>[] = [
    { key: "copy", label: "Copy", flex: 2, render: (d) => <Strong>{documentOpen(d, carId).title}</Strong> },
    { key: "for", label: "For", flex: 2, render: (d) => <Plain>{[d.for_name, d.edition === "dealer-file" ? "(internal)" : null].filter(Boolean).join(" ") || "—"}</Plain> },
    { key: "version", label: "Version", flex: 1, render: (d) => <Plain>{d.version != null ? (d.versions && d.versions > 1 ? `${d.version} of ${d.versions}` : String(d.version)) : "—"}</Plain> },
    { key: "made", label: "Made", flex: 1, render: (d) => <Text style={{ color: c.textSecondary, fontSize: 14 }}>{shortTime(d.created_at)}</Text> },
    { key: "seal", label: "Seal", flex: 1, render: (d) => <Badge label={d.sealed ? "Sealed" : "Not sealed"} tone={d.sealed ? "ok" : "warn"} /> },
    { key: "open", label: "", flex: 1, align: "right", render: (d) => {
      const target = documentOpen(d, carId);
      const key = `${target.title}-${d.version ?? ""}-${d.created_at ?? ""}`;
      return target.path ? (
        <Button size="small" label="Open" testID="admin-document-open" loading={opening === key} disabled={!!opening}
          onPress={() => open(key, `${target.path}?t=${Date.now()}`, `Couldn't open the ${target.title}`)} />
      ) : null;
    } },
  ];
  const chargeColumns: Column<CarRecords["charges"][number]>[] = [
    { key: "item", label: "Item", flex: 2, render: (r) => <Plain>{r.item}</Plain> },
    { key: "at", label: "Date", flex: 1, render: (r) => <Text style={{ color: c.textSecondary, fontSize: 14 }}>{shortTime(r.at).split(",")[0]}</Text> },
    { key: "amount", label: "Amount", flex: 1, align: "right", render: (r) => <Plain right>{r.amount_zar != null ? formatRand(r.amount_zar, 2) : "—"}</Plain> },
  ];
  const payer = charges.find((x) => x.payer_name)?.payer_name;
  return (
    <View style={{ gap: 16 }}>
      <Card title="Trust Report copies" description="Each copy is kept as it was built; the latest five per copy" flush testID="admin-documents">
        {documents.length ? <Rows columns={columns} rows={documents} rowKey={(d) => `${d.kind}-${d.edition}-${d.audience}-${d.for_name}-${d.version}`} />
          : <View style={{ padding: 16 }}><Muted>No copies have been built for this car yet.</Muted></View>}
      </Card>
      <Cols>
        <Card title="Charges for this car" description={payer ? `Recorded for ${payer}` : "What was charged for this car"} flush>
          {charges.length ? <Rows columns={chargeColumns} rows={charges} rowKey={(r) => `${r.item}-${r.at}`} />
            : <View style={{ padding: 16 }}><Muted>Nothing has been charged for this car.</Muted></View>}
        </Card>
        <Card title="Shared links" description="Read-only Trust Report links the dealer sent">
          {shares.length ? (
            <View style={{ gap: 8 }}>
              {shares.map((s, i) => (
                <View key={i} style={{ flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <Plain>{`Made ${shortTime(s.created_at)}`}</Plain>
                  <Muted>{s.expires_at ? `ends ${fullTime(s.expires_at)}` : ""}</Muted>
                  {s.status ? <Badge label={s.status} tone={s.status === "active" ? "info" : "neutral"} /> : null}
                  {s.opened ? <Muted>{typeof s.opened === "number" ? `opened ${s.opened} time${s.opened === 1 ? "" : "s"}` : "opened"}</Muted> : null}
                </View>
              ))}
            </View>
          ) : <Muted>No shared links for this car.</Muted>}
        </Card>
      </Cols>
    </View>
  );
}
