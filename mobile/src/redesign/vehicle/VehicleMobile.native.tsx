/** Installed apps. Keep the owner-side data, tabs, quote history and outcome sheets on the same screen. */
import React from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { EstimateTag } from "../InfoTip";
import { rand } from "../format";
import { TYPE } from "../fonts";
import { PhoneHeader, phone } from "../Phone";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { KV, Panel, TabsBar } from "../ui";
import { DealLogButton } from "./DealLog";
import { Overlays } from "./Overlays";
import { OutcomeSheets } from "./parts";
import { ReceivedApp } from "./ReceivedApp";
import { PhotosTab, TabBody, tabsFor } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";

export { CoverItem } from "./ReceivedApp";

const sand = [TYPE.textSm, { color: C.sand }];

export function VehicleMobile({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const now = useNow();
  const router = useRouter();
  const { trade, retail } = x.tu;
  const canClose = !x.committed && x.canEdit && x.stage !== "await";
  const back = backToDesk ?? (() => (router.canGoBack() ? router.back() : router.replace("/submissions")));
  return (
    <SafeAreaView edges={["top", "bottom"]} style={phone.frame}>
      <PhoneHeader title="Covers received" back={back} right={<DealLogButton sub={x.sub} />} />
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 28 }}
      >
        <ReceivedApp x={x} now={now} canClose={canClose} />
        <View style={phone.page}>
          <View style={{ gap: 6, zIndex: 2 }} testID="covers-reference-figures">
            {x.tu.estimate ? <EstimateTag answered={x.tu.answered} /> : null}
            <Text style={sand}>
              {[
                trade == null ? null : `${x.tu.estimate ? "Estimated trade" : "TransUnion trade"} ${rand(trade)}`,
                retail == null
                  ? null
                  : `${x.tu.estimate ? "Estimated retail" : "TransUnion retail"} ${rand(retail)}`,
              ]
                .filter(Boolean)
                .join(" · ") || "Reference figures unavailable"}
            </Text>
            {!x.tu.estimate && x.tu.note ? (
              <Text style={sand} testID="covers-tu-latest">
                {[x.tu.note, x.tu.previous].filter(Boolean).join(" ")}
              </Text>
            ) : null}
          </View>
          <View>
            <TabsBar
              label="Car details"
              tabs={tabsFor(false)}
              value={x.tab}
              onChange={(k) => x.setTab(k as never)}
              testID="tab"
            />
            <View role="tabpanel" style={{ paddingTop: 8 }}>
              {x.tab === "photos" ? <PhotosTab photos={x.sub?.photos} onOpen={x.openPhoto} /> : <TabBody x={x} />}
            </View>
          </View>
          <Panel>
            <KV
              items={[
                ...x.specs.map((sp) => [sp.k, sp.v] as [string, string]),
                ...(x.sub?.vin ? [["VIN", x.sub.vin, "mono"] as [string, string, "mono"]] : []),
              ]}
            />
          </Panel>
        </View>
      </ScrollView>
      <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}
