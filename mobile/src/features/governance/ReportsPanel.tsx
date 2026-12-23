/** Reports (#292): a period's audit trail and system log as tables, each downloadable as CSV. Running one is recorded. */
import React, { useEffect, useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import Download from "lucide-react-native/icons/download";
import FileBarChart from "lucide-react-native/icons/file-bar-chart";
import Play from "lucide-react-native/icons/play";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { Button, Card, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import { downloadCsv, rangeBounds, rangeProblem, toQuery, when, type Range } from "./data";
import { Chips, Problem, RangePicker } from "./parts";

type Section = { title: string; columns: string[]; rows: (string | number | null)[][]; note?: string };
type Report = { name: string; title: string; description: string; since: string; until: string; generated_at: string; sections: Section[] };

export function ReportsPanel() {
  const { c } = useAdminUi();
  const [available, setAvailable] = useState<{ name: string; title: string; description: string }[]>([]);
  const [name, setName] = useState<string>("activity");
  const [range, setRange] = useState<Range>({ key: "7d", from: "", to: "" });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const held = !!rangeProblem(range);
  const bounds = useMemo(() => rangeBounds(range.key === "all" ? { ...range, key: "30d" } : range), [range]);

  useEffect(() => {
    apiFetch("/api/admin/reports").then((r: any) => setAvailable(r?.reports || []))
      .catch((e: any) => setError(e?.message || "Couldn't load the list of reports."));
  }, []);

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await apiFetch(`/api/admin/reports/${name}${toQuery(bounds)}`));
    } catch (e: any) {
      setReport(null);
      setError(e?.message || "Couldn't run the report.");
    } finally {
      setLoading(false);
    }
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const saved = await downloadCsv(`/api/admin/reports/${name}/export.csv`, bounds, `tradeapp-${name}.csv`);
      if (saved) toast.success("Report downloaded", "The export is on the audit trail.");
      else toast.warning("Export needs the web admin", "Open the admin cockpit in a browser to download the file.");
    } catch (e: any) {
      toast.error("Couldn't export the report", e);
    } finally {
      setExporting(false);
    }
  };
  const chosen = available.find((r) => r.name === name);

  return (
    <View testID="reports-panel">
      <Card style={{ marginBottom: 16 }}>
        <View style={{ gap: 12 }}>
          {available.length ? <Chips label="Report" testID="report-name" options={available.map((r) => ({ value: r.name, label: r.title }))} value={name as any} onChange={(n) => { setName(n); setReport(null); }} /> : null}
          {chosen ? <Text style={{ color: c.textSecondary, fontSize: 13 }}>{chosen.description}</Text> : null}
          <RangePicker value={range} onChange={setRange} testID="report-range" />
          {range.key === "all" ? <Text style={{ color: c.textSecondary, fontSize: 12 }}>A report covers a set period: &quot;All time&quot; runs the last 30 days. Use Custom for other dates (up to a year).</Text> : null}
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button testID="report-run" variant="primary" icon={Play} label="Run report" onPress={run} loading={loading} disabled={held} />
            <Button testID="report-export" icon={Download} label="Export CSV" onPress={exportCsv} loading={exporting} disabled={held || Platform.OS !== "web"} />
          </View>
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>A summary of the week is e-mailed to every admin on Monday morning.</Text>
        </View>
      </Card>
      <Problem text={error} />
      {!report && !loading && !error ? <Card><EmptyState icon={FileBarChart} title="Choose a report and a period, then run it" /></Card> : null}
      {report ? (
        <View style={{ gap: 12 }}>
          <Text testID="report-period" style={{ color: c.textSecondary, fontSize: 12 }}>{report.title} · {when(report.since)} to {when(report.until)} · run {when(report.generated_at)}</Text>
          {report.sections.map((s) => (
            <Card key={s.title} title={s.title} flush testID={`report-section-${s.title}`}>
              {s.rows.length ? (
                <View>
                  <View style={{ flexDirection: "row", paddingHorizontal: 16, paddingVertical: 8, backgroundColor: c.cardElev }}>
                    {s.columns.map((col, i) => <Text key={col} style={{ flex: i === s.columns.length - 1 ? 1 : 2, color: c.textSecondary, fontSize: 11, fontWeight: "600", textAlign: i === s.columns.length - 1 ? "right" : "left" }}>{col}</Text>)}
                  </View>
                  {s.rows.map((row, r) => (
                    <View key={r} style={{ flexDirection: "row", paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: 1, borderTopColor: c.border }}>
                      {row.map((cell, i) => <Text key={i} selectable style={{ flex: i === row.length - 1 ? 1 : 2, color: c.text, fontSize: 13, paddingRight: 8, textAlign: i === row.length - 1 ? "right" : "left" }}>{cell === "" || cell === null ? "—" : String(cell)}</Text>)}
                    </View>
                  ))}
                </View>
              ) : <Text style={{ color: c.textSecondary, fontSize: 13, padding: 16 }}>Nothing in this period.</Text>}
            </Card>
          ))}
        </View>
      ) : null}
    </View>
  );
}
