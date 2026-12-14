import React, { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";
import { DealerPerformance } from "./DealerPerformance";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Back, Btn, Callout, Empty, Field, Panel, Row, Rows, Tag } from "../ui";

type Site = { id: string; name: string; province?: string; active_users: number; groups: { name: string }[] };
type Member = { id: string; dealer_info?: { first_name?: string; last_name?: string; job_title?: string };
  active?: boolean; archived_at?: string };
type Directory = { dealerships?: Site[]; users?: Member[]; next_after?: string };
const directory = "/api/admin/dealer-directory";
const line = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 } as const;

export function DealerReporting({ onClose }: { onClose: () => void }) {
  const [performance, setPerformance] = useState(false);
  const [site, setSite] = useState<Site>();
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [teamPages, setTeamPages] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<Directory>();
  const [error, setError] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      if (term.trim() !== search) { setPages([]); setSearch(term.trim()); }
    }, 250);
    return () => clearTimeout(timer);
  }, [term, search]);
  const cursors = site ? teamPages : pages;
  const move = site ? setTeamPages : setPages;
  const after = cursors[cursors.length - 1] || "";
  const path = site
    ? directory + "/team?" + new URLSearchParams({ dealership_id: site.id, after, limit: "20" })
    : directory + "?" + new URLSearchParams({ q: search, after, status: "active", limit: "20" });
  useFocusEffect(useCallback(() => {
    if (performance) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPage(undefined); setError("");
    apiFetch(path, { signal }).then(data => {
      if (!signal.aborted) setPage(data);
    }).catch(e => { if (!signal.aborted) setError(e?.message || "Unable to load reporting"); });
    return () => controller.abort();
  }, [path, retry, performance]));

  if (performance) return <DealerPerformance onClose={() => setPerformance(false)} />;
  return <View style={{ gap: 16 }} testID="dealer-reporting">
    <View style={[line, { justifyContent: "space-between" }]}>
      <Back label={site ? "Dealerships" : "Profile"} onPress={site ? () => setSite(undefined) : onClose} />
      <Tag label="Read-only" />
    </View>
    <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{site?.name || "Regional reporting"}</Text>
    {!site && <Btn small label="Performance" style={{ alignSelf: "flex-start" }} onPress={() => setPerformance(true)} />}
    {!site && <Field accessibilityLabel="Search dealerships" placeholder="Search dealerships" autoCapitalize="none"
      maxLength={120} value={term} onChangeText={setTerm} />}
    <Panel title={site ? "Team" : page?.dealerships?.[0]?.groups[0]?.name || "My dealerships"}
      right={<Btn label="Refresh" small disabled={!page && !error} onPress={() => setRetry(v => v + 1)} />}>
      {error ? <Callout>{error}</Callout> : !page ? <Empty text="Loading…" /> :
        site ? !page.users?.length ? <Empty text="No visible team members" /> : <Rows>{page.users.map(person =>
          <Row key={person.id}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[TYPE.textMd, { color: C.white }]}>{[person.dealer_info?.first_name, person.dealer_info?.last_name].filter(Boolean).join(" ") || "Dealer user"}</Text>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{person.dealer_info?.job_title || "Dealer"}</Text>
            </View>
            <Tag label={person.archived_at ? "Archived" : person.active === false ? "Suspended" : "Active"} />
          </Row>)}</Rows> :
          !page.dealerships?.length ? <Empty text={search ? "No matching dealerships" : "No assigned dealerships"} /> :
            <Rows>{page.dealerships.map(d => <Row key={d.id}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[TYPE.textMd, { color: C.white }]}>{d.name}</Text>
                <Text style={[TYPE.textSm, { color: C.sand }]}>{d.province || "Region not set"} · {d.active_users} active {d.active_users === 1 ? "user" : "users"}</Text>
              </View>
              <Btn small label="View team" onPress={() => { setTeamPages([]); setSite(d); }} />
            </Row>)}</Rows>}
      {(cursors.length > 0 || page?.next_after) && <View style={line}>
        <Btn small label="Previous" disabled={!cursors.length} onPress={() => move(cursors.slice(0, -1))} />
        <Btn small label="Next" disabled={!page?.next_after} onPress={() => { if (page?.next_after) move([...cursors, page.next_after]); }} />
      </View>}
    </Panel>
  </View>;
}
