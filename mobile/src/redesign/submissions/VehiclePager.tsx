import React from "react";
import { Text, View } from "react-native";
import { phone as p } from "../Phone";
import { Btn } from "../ui";
import type { useListPages } from "./useListPages";

type Page = Pick<ReturnType<typeof useListPages>, "previous" | "more" | "offset" | "total" | "limit">;

export function VehiclePager({ page, id }: { page: Page; id: string }) {
  if (!page.previous && !page.more) return null;
  return (
    <View style={[p.row, { flexWrap: "wrap", justifyContent: "space-between" }]}>
      <Btn small kind="graphite" style={{ minHeight: 44 }} label="Previous" disabled={!page.previous}
        onPress={page.previous} testID={`${id}-previous`} />
      {page.total ? <Text accessibilityLiveRegion="polite" style={p.small}>
        {`${page.offset + 1}–${Math.min(page.total, page.offset + page.limit)} of ${page.total}`}
      </Text> : null}
      <Btn small style={{ minHeight: 44 }} label="Next" disabled={!page.more} onPress={page.more} testID={`${id}-more`} />
    </View>
  );
}
