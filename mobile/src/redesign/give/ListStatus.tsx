/** Above the cars: loading, a failed load with Retry, a list cut at the server's limit, and economy mode's Refresh. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { manualMonitoring } from "@/src/features/operations/economy";
import { body } from "../fonts";
import { useTokens } from "../tokens";
import { Btn } from "../ui";
import type { Give } from "./useGiveCover";

/** `endless`: the phone's list loads more as it is scrolled and counts its cars beside the search. */
export function ListStatus({ g, headerRefresh, endless }: { g: Give; headerRefresh?: boolean; endless?: boolean }) {
  const t = useTokens();
  const line = (text: string, testID: string, color = t.muted) => <Text testID={testID} style={[body(400), s.l13, { color }]}>{text}</Text>;
  return (
    <>
      {g.loading ? line("Loading cars…", "give-loading") : null}
      {g.error ? (
        <View testID="give-error" style={[s.box, { borderColor: t.danger }]}>
          {line(g.hasData ? `Couldn't refresh the cars (${g.error}). Showing the last ones loaded.` : `Couldn't load the cars (${g.error}).`, "give-error-text", t.text)}
          <Btn label="Retry" size={13} onPress={g.retry} testID="give-retry" />
        </View>
      ) : null}
      {g.more && !endless ? (
        <View style={s.row} testID="give-pages">
          {line(g.pageError ?? (g.remote ? `Showing ${g.res.length} of ${g.total} cars.` :
            g.on ? "Filters apply to loaded cars. More are available." : "More cars available."), "give-page-note")}
          <Btn label={g.fetching ? "Loading…" : "Load more"} disabled={g.fetching} kind="link" size={13} onPress={g.loadMore} testID="give-more" />
        </View>
      ) : null}
      {!endless && g.remote && g.hasData && !g.more && g.on ? line(g.countLine, "give-result-count") : null}
      {g.cut ? line(g.personalised ? `Showing up to ${g.cut} cars in preference order, plus cars returned for another price. More cars are available.` : `Showing the newest ${g.cut} only. There are more than the list can hold.`, "give-cut") : null}
      {g.unavailable.length ? (
        <View style={s.row} testID="give-saved-gone">
          {line(`${g.unavailable.length} saved car${g.unavailable.length === 1 ? " is" : "s are"} no longer available.`, "give-saved-gone-text")}
          <Btn label="Remove" kind="link" size={13} onPress={g.forgetUnavailable} testID="give-saved-forget" />
        </View>
      ) : null}
      {!headerRefresh && manualMonitoring() && !g.error ? (
        <Btn label="Refresh now" kind="link" size={13} onPress={g.reload} testID="give-refresh" style={{ alignSelf: "flex-start", minHeight: 44 }} />
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  l13: { fontSize: 13, lineHeight: 20.15, flexShrink: 1 },
  box: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
});
