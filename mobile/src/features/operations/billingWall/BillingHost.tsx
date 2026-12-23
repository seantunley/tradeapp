import { diagnose } from "../diagnose";
import React, { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { manualMonitoring } from "../economy";
import { useInsight } from "../noc/useInsight";
import type { Snapshot } from "./model";
import BillingSurface from "./BillingSurface";

type Props = { onExit: () => void };

export default function BillingHost({ onExit }: Props) {
  const { user } = useAuth();
  return <Reader key={user?.id} onExit={onExit} />;
}

function Reader({ onExit }: Props) {
  const [months, cycle] = useState(0);
  const [details, inspect] = useState(false);
  const [paused, pause] = useState(false);
  const manual = manualMonitoring();
  const path = "/api/operations/billing/wall?months_ago=" + months;
  // A register is deliberately requested, held still while inspected, then discarded.
  const reading = useInsight<Snapshot>(path + (details ? "&details=true" : ""), null, undefined, paused && !details);
  const { data, failing, receivedAt, reload } = reading;
  // A failed read keeps the last figures on screen, marked, and is tried again on the same minute. Off stays off.
  const off = data?.enabled === false;
  useEffect(() => {
    if (manual || paused || details || off) return;
    const timer = setInterval(reload, 60000);
    return () => clearInterval(timer);
  }, [receivedAt, manual, paused, details, off, reload]);
  return <View testID="billing-noc" style={{ flex: 1, backgroundColor: "#0b0e11" }}>
    <BillingSurface
      key={months}
      dom={{
        useExpoDOMWebView: false, style: { flex: 1, backgroundColor: "#0b0e11" },
        bounces: false, allowFileAccessFromFileURLs: false, allowUniversalAccessFromFileURLs: false,
        javaScriptCanOpenWindowsAutomatically: false, sharedCookiesEnabled: false,
        onShouldStartLoadWithRequest: ({ url }) =>
          url === "about:blank" || url.startsWith("file://") || (__DEV__ && url.includes("/_expo/@dom/")),
      }}
      input={{ data, months, manual, details, failing, receivedAt, paused, web: Platform.OS === "web" }}
      onExit={async () => onExit()}
      onCheck={async () => diagnose("billing")}
      onRefresh={async () => { if (!paused || details) reload(); }}
      onPause={async () => { if (!manual && !details && data?.enabled) pause(!paused); }}
      onDetails={async (show: boolean) => {
        if (typeof show === "boolean") { pause(false); inspect(show); }
      }}
      onCycle={async (n: number) => {
        if (Number.isInteger(n) && n >= 0 && n <= 11) { pause(false); inspect(false); cycle(n); }
      }}
    />
  </View>;
}
