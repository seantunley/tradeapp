import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { estimateLine, valueLabel, valueSource, type carValues } from "@/src/features/vehicle/tuAnswer";
import { EstimateBadge, EstimateTag } from "./InfoTip";
import { body, TYPE } from "./fonts";
import { rand } from "./format";
import { C, radius } from "./tokens";

const TRANSUNION_WORDMARK = require("@/assets/transunion-logo.png");

export function TransUnionWordmark({ small = false }: { small?: boolean }) {
  const mark = <Image source={TRANSUNION_WORDMARK} style={small ? s.wordmarkSmall : s.wordmark} resizeMode="contain" accessibilityLabel="TransUnion" />;
  return small ? <View style={s.wordmarkPill}>{mark}</View> : mark;
}

export function ValueSourceBadge({ values, testID, plain }: { plain?: boolean; values: ReturnType<typeof carValues>; testID?: string }) {
  const source = valueSource(values);
  if (!source) return null;
  const official = source === "TransUnion";
  const description = official
    ? "The vehicle’s trade and retail reference figures come from TransUnion."
    : estimateLine(values.answered);
  return (
    <View accessible accessibilityLabel={`${source}. ${description}`} tabIndex={0} {...({ dataSet: { tooltip: description, focusRoom: "1" } } as object)}
      testID={testID && `${testID}-${official ? "transunion" : "estimate"}`}>
      {plain ? <Text style={[TYPE.textSm, { color: C.white }]}>{source}</Text> : official ? <TransUnionWordmark small /> : <EstimateBadge compact />}
    </View>
  );
}

export function DesktopValuation({ trade, retail, estimate, answered, actions }: {
  trade: number | null; retail: number | null; estimate: boolean; answered: boolean; actions?: React.ReactNode;
}) {
  const amountSize = actions ? { fontSize: Math.max(trade ?? 0, retail ?? 0) >= 1_000_000 ? 16 : 18 } : null;
  return (
    <View style={s.strip} testID="desktop-valuation">
      {trade == null && retail == null ? <Text style={s.label}>Reference figures unavailable</Text> : <View style={[s.figures, !!actions && s.withActions]}>
        <View style={s.source} testID={estimate ? "spec-estimate" : undefined}>
          {estimate ? <EstimateTag answered={answered} wrap /> : (
            <TransUnionWordmark />
          )}
        </View>
        <View style={s.values}>
          <View style={s.value} testID="valuation-trade">
            <Text style={[s.label, !!actions && s.compactLabel]}>{valueLabel("trade", estimate)}</Text>
            <Text style={[s.amount, amountSize]}>{trade == null ? "" : rand(trade).replace(/ /g, "\u00a0")}</Text>
          </View>
          <View style={s.value} testID="valuation-retail">
            <Text style={[s.label, !!actions && s.compactLabel]}>{valueLabel("retail", estimate)}</Text>
            <Text style={[s.amount, amountSize]}>{retail == null ? "" : rand(retail).replace(/ /g, "\u00a0")}</Text>
          </View>
        </View>
      </View>}
      {actions ? <View style={s.actions}>{actions}</View> : null}
    </View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 8 },
  figures: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 8, flexGrow: 1, minWidth: 0 },
  withActions: { flexBasis: 376 },
  actions: { marginLeft: "auto" },
  source: { width: 170, minHeight: 46, justifyContent: "center" },
  wordmark: { width: 120, height: 32 },
  wordmarkPill: { width: 94, height: 32, alignItems: "center", justifyContent: "center", backgroundColor: "#10343D",
    borderWidth: 1, borderColor: "rgba(0,172,200,0.50)", borderRadius: radius.pill },
  wordmarkSmall: { width: 76, height: 21, transform: [{ translateY: -1 }] },
  values: { flexDirection: "row", alignItems: "flex-start", flexGrow: 1, flexBasis: 198, minWidth: 198, maxWidth: 290, gap: 8,
    borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 8 },
  value: { flex: 1, minWidth: 0 },
  label: { ...TYPE.textXs, color: C.paper },
  compactLabel: { fontSize: 11 },
  amount: { ...body(700), color: C.white, fontSize: 19, lineHeight: 24, fontVariant: ["tabular-nums"] },
});
