import { Text, View } from "react-native";
import { Badge, Card, formatRand } from "@/src/features/admin-shell/ui";
import { serviceRows } from "@/src/redesign/vehicle/model";
import { Chip, Chips, Cols, Fact, Facts, Kv, Muted, Plain, Rows, Strong, type Column } from "./parts";
import {
  conditionRatings, panelRows, planWord, reconLines, tyreRows, warrantyStatus, type Car, type ReconLine,
} from "./model";

type PanelRow = ReturnType<typeof panelRows>[number];
type TyreRow = ReturnType<typeof tyreRows>[number];

// The panel's recon amount as the dealer entered it on the panel map (`recon_zar`); the same amount is a line in
// Reconditioning below, counted there once. Paint readings only on older records that have them.
const PANEL_COLUMNS: Column<PanelRow>[] = [
  { key: "panel", label: "Panel", flex: 2, render: (r) => <Plain>{r.panel}</Plain> },
  { key: "state", label: "State", flex: 2, render: (r) => <Plain>{r.state}</Plain> },
  { key: "recon", label: "Recon", flex: 1, align: "right", render: (r) => <Plain right>{r.recon != null ? formatRand(r.recon) : "—"}</Plain> },
];
const MICRONS_COLUMN: Column<PanelRow> = { key: "microns", label: "Paint (microns)", flex: 1, align: "right", render: (r) => <Plain right>{r.microns ?? "—"}</Plain> };
const TYRE_COLUMNS: Column<TyreRow>[] = [
  { key: "wheel", label: "Wheel", flex: 1, render: (r) => <Plain>{r.wheel}</Plain> },
  { key: "tread", label: "Tread (mm)", flex: 1, align: "right", render: (r) => <Plain right>{r.tread != null ? r.tread.toFixed(1) : "—"}</Plain> },
  { key: "state", label: "Condition", flex: 2, render: (r) => <Plain>{r.state || "—"}</Plain> },
];
const RECON_COLUMNS: Column<ReconLine & { total?: boolean }>[] = [
  { key: "line", label: "Line", flex: 2, render: (r) => (r.total ? <Strong>Total</Strong> : <Plain>{r.line}</Plain>) },
  { key: "area", label: "Area", flex: 1, render: (r) => <Plain>{r.area}</Plain> },
  { key: "photos", label: "Photos", flex: 1, render: (r) => <Plain>{r.total ? "" : r.photos}</Plain> },
  { key: "amount", label: "Amount", flex: 1, align: "right", render: (r) => (r.total ? <Strong>{formatRand(r.amount)}</Strong> : <Plain right>{formatRand(r.amount)}</Plain>) },
];

/** Vehicle: the condition the dealer described, panels, tyres, history, plans and extras, and reconditioning. */
export function VehicleTab({ car }: { car: Car }) {
  const ratings = conditionRatings(car);
  const panels = panelRows(car);
  const tyres = tyreRows(car);
  const recon = reconLines(car);
  const extras: string[] = [...(Array.isArray(car.extras_fitted) ? car.extras_fitted : []), ...(car.extras_other ? [car.extras_other] : [])];
  const accident = car.accident_damage == null ? "Not recorded"
    : car.accident_damage ? `Yes${Array.isArray(car.accident_damage_types) && car.accident_damage_types.length ? `: ${car.accident_damage_types.join(", ")}` : ""}` : "None";
  const paint = car.paint_evidence == null ? "Not recorded" : car.paint_evidence ? car.paint_quality || "Evidence of a repaint" : "No repaint noted";
  const lastService = [car.last_service_date && car.last_service_date !== "TBC" ? car.last_service_date : null,
    car.last_service_mileage ? `${Number(car.last_service_mileage).toLocaleString("en-ZA")} km` : null].filter(Boolean).join(" at ");
  return (
    <View style={{ gap: 16 }}>
      <Card title="Condition">
        <View style={{ gap: 14 }}>
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <Muted>Overall, as the dealer chose it:</Muted>
            {car.overall_condition ? <Badge label={String(car.overall_condition)} tone="ok" /> : <Muted>Not chosen</Muted>}
            {car.unseen ? <Badge label="Vehicle unseen" tone="warn" /> : null}
          </View>
          <Facts>
            {ratings.map((r) => (
              <Fact key={r.label} label={r.label} value={r.value != null ? <>{r.value}<Text style={{ fontSize: 13, fontWeight: "400" }}>{" / 10"}</Text></> : "—"} />
            ))}
          </Facts>
        </View>
      </Card>

      <Cols>
        <Card title="Body panels" description={`${panels.length} panel${panels.length === 1 ? "" : "s"} marked`} flush>
          {panels.length ? (
            <Rows columns={panels.some((p) => p.microns != null) ? [...PANEL_COLUMNS, MICRONS_COLUMN] : PANEL_COLUMNS} rows={panels} rowKey={(r) => r.key} />
          ) : <View style={{ padding: 16 }}><Muted>No panels were marked.</Muted></View>}
        </Card>
        <Card title="Tyres" description={car.rim_size ? `Rim size ${car.rim_size} inch` : undefined} flush>
          {tyres.length ? <Rows columns={TYRE_COLUMNS} rows={tyres} rowKey={(r) => r.key} /> : <View style={{ padding: 16 }}><Muted>No tyre readings were recorded.</Muted></View>}
        </Card>
      </Cols>

      <Cols>
        <Card title="History and paint">
          <Kv
            rows={[
              ["Previous accident damage", accident],
              ["Paint repair quality", paint],
              ["Windscreen", car.windscreen_condition || "Not recorded"],
              ["Service history", car.service_history || "Not recorded"],
              ...serviceRows(car),
              ["Last service", lastService || "Not recorded"],
            ]}
          />
        </Card>
        <Card title="Plans and extras">
          <Kv
            rows={[
              ["Factory warranty", planWord(warrantyStatus(car))],
              ["Maintenance plan", planWord(car.maintenance_plan_status)],
              ["Service plan", planWord(car.service_plan_status)],
              ["Extras fitted", extras.length ? <Chips>{extras.map((e) => <Chip key={e} label={e} />)}</Chips> : "None"],
            ]}
          />
        </Card>
      </Cols>

      <Card title="Reconditioning" flush>
        {recon.lines.length ? (
          <Rows columns={RECON_COLUMNS} rows={[...recon.lines, { key: "total", line: "Total", area: "", photos: 0, amount: recon.total, total: true }]} rowKey={(r) => r.key} />
        ) : (
          <View style={{ padding: 16 }}><Muted>No reconditioning lines.</Muted></View>
        )}
      </Card>
    </View>
  );
}
