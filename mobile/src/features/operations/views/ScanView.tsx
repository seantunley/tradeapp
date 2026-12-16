import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Text, View } from "react-native";
import { Grid, StatTile } from "../noc/Tiles";
import { useInsight } from "../noc/useInsight";
import { Card, DesktopConsole, Empty, Meter, Row, Segmented, useLayout, useOpsStyles } from "../ui";

type Summary = { total: number; success_rate: number | null; median_ms: number | null };
/** The server's photo decodes: how they ended, how many each barcode pass read (every pass, in the order tried, 0
 * where none), the median decode time (over median_sample of the latest; capped when median_capped). */
type Decodes = { total: number; by_result: Record<string, number>; by_pass: Record<string, number>; median_decode_ms: number | null;
  median_sample?: number; median_capped?: boolean; dropped_since_start?: number };
type Window = Summary & { days: number; by_result: Record<string, number>; by_platform: Record<string, Summary>;
  median_sample: number; median_capped: boolean; server?: Decodes };
export type ScanMetrics = { windows: Window[] };

const RESULTS: [string, string][] = [["live", "Live barcode"], ["photo", "Photo barcode"], ["upload", "Uploaded photo"],
  ["ocr", "Text reading"], ["manual", "Typed in (gave up)"], ["cancelled", "Left without a disc"]];
const PLATFORMS: [string, string][] = [["web", "Web"], ["ios", "iPhone"], ["android", "Android"]];
// How a photo sent to the server ended: read, genuinely not read, or never properly tried (the server says which).
const DECODED: [string, string][] = [["barcode", "Barcode"], ["ocr", "Text reading"], ["no_read", "Not read"],
  ["invalid_image", "Not a photo"], ["too_large", "Too large"], ["busy", "Reader busy"], ["timeout", "Text reading too slow"],
  ["ai_unavailable", "Text reading off"], ["error", "Server error"]];
const pct = (v: number | null) => (v == null ? "–" : `${Math.round(v * 1000) / 10}%`);
const secs = (ms: number | null) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`);

/** Licence disc scans (#261, backend routes/scan_events.py): how often a scan reads the disc, how, and how fast. */
export function ScanView() {
  const { s } = useOpsStyles();
  const desktop = React.useContext(DesktopConsole);
  const { wide } = useLayout();
  const [days, setDays] = useState(7);
  const got = useInsight<ScanMetrics>("/api/operations/scan-metrics", 60000);
  const w = got.data?.windows.find((x) => x.days === days);
  if (!w) return <Card><Empty icon="scan-outline" title={got.failing ? "Scan figures unavailable. Retrying." : "Loading scan figures"} /></Card>;
  // Nothing recorded in the longest window: say so, rather than show zeros as if scanning were measured.
  if (!got.data!.windows.some((x) => x.total > 0)) return (
    <Card title="Disc scans">
      <View testID="ops-scans-collecting">
        <Empty icon="hourglass-outline" title="Collecting: no disc scans recorded yet"
          detail="Figures appear here once the app's scan screen reports how each scan ended. Nothing has been measured so far." />
      </View>
    </Card>
  );
  return (
    <View testID="ops-scans" style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Segmented label="Period" value={days} onChange={setDays} options={[{ value: 7, label: "7 days" }, { value: 30, label: "30 days" }]} />
        <Text style={s.meta}>From the scan events the app reports; only scans since reporting began are counted.</Text>
      </View>
      <DesktopRegister title="Disc scan results" panel="Scan quality" icon="scan-outline" period={"Last " + days + " days"}
        columns={["Result","Scans","Share","Method"]} stale={got.failing} link={["performance","Performance"]}
        guide="Compare barcode reads with photo uploads by platform. Check camera permissions and image clarity when manual entries rise."
        rows={w.total ? RESULTS.map(([id,label]) => ({
          id, testID:"scan-result-"+id, values:[label,w.by_result[id],pct(w.by_result[id]/w.total),id === "cancelled" ? "Cancelled" : id === "manual" ? "Manual" : "Read"],
          details:<Meter percent={100*w.by_result[id]/w.total}/>
        })) : []}/>
      <Grid>
        <StatTile testID="scan-success" label="Scan success rate" value={pct(w.success_rate)} note="Read by barcode, photo or text; not typed in or left" />
        <StatTile label="Scans" value={String(w.total)} />
        <StatTile label="Median time to a read" value={secs(w.median_ms)}
          note={w.median_capped ? `From opening the scanner; the latest ${w.median_sample} reads` : "From opening the scanner"} />
      </Grid>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        {!desktop && <Card title="How scans ended" style={wide ? { flex: 1 } : { alignSelf: "stretch" }}>
          {RESULTS.map(([id, label], i) => {
            const share = w.total ? w.by_result[id] / w.total : null;
            return (
              <Row key={id} first={i === 0}>
                <View testID={`scan-result-${id}`} style={{ flex: 1, gap: 4 }}>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Text style={[s.body, { flex: 1 }]}>{label}</Text>
                    <Text style={[s.meta, s.number]}>{`${w.by_result[id]} · ${pct(share)}`}</Text>
                  </View>
                  <Meter percent={share == null ? null : share * 100} />
                </View>
              </Row>
            );
          })}
        </Card>}
        <Card title="By platform" style={wide ? { flex: 1 } : { alignSelf: "stretch" }}>
          {PLATFORMS.map(([id, label], i) => {
            const p = w.by_platform[id];
            return (
              <Row key={id} first={i === 0}>
                <View testID={`scan-platform-${id}`} style={{ flex: 1, flexDirection: "row", gap: 12 }}>
                  <Text style={[s.bodyStrong, { flex: 1 }]}>{label}</Text>
                  <Text style={[s.meta, s.number]}>{`${p.total} scans · ${pct(p.success_rate)} read · ${secs(p.median_ms)}`}</Text>
                </View>
              </Row>
            );
          })}
        </Card>
      </View>
      {w.server ? <ServerDecodes d={w.server} /> : null}
    </View>
  );
}

/** Photos the server decoded: how each ended, and which barcode pass read it, so passes that never read one can go. */
function ServerDecodes({ d }: { d: Decodes }) {
  const { s } = useOpsStyles();
  const passes = Object.entries(d.by_pass);
  const read = d.by_result.barcode ?? 0;
  return (
    <Card title="Photos read on the server" style={{ alignSelf: "stretch" }}>
      <View testID="scan-server" style={{ gap: 8 }}>
        <Text style={[s.meta, s.number]}>
          {`${d.total} photos · ${DECODED.filter(([id], i) => i < 3 || d.by_result[id]).map(([id, label]) => `${label} ${d.by_result[id] ?? 0}`).join(" · ")}`
            + ` · median decode ${secs(d.median_decode_ms)}${d.median_capped ? ` (latest ${d.median_sample})` : ""}`}
        </Text>
        {d.dropped_since_start ? (
          <Text style={s.meta} testID="scan-server-dropped">
            {`${d.dropped_since_start} not recorded since this server started (database slow or busy): the figures may be short`}
          </Text>
        ) : null}
        {read ? passes.map(([pass, n], i) => ( // every pass, 0s included: one that never reads a disc can go
          <Row key={pass} first={i === 0}>
            <View testID={`scan-pass-${pass}`} style={{ flex: 1, gap: 4 }}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Text style={[s.body, { flex: 1 }]}>{pass}</Text>
                <Text style={[s.meta, s.number]}>{`${n} · ${pct(read ? n / read : null)}`}</Text>
              </View>
              <Meter percent={read ? (n / read) * 100 : null} />
            </View>
          </Row>
        )) : <Text style={s.meta}>No barcode read from a photo in this period.</Text>}
      </View>
    </Card>
  );
}
