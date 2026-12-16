/**
 * A shared car's valuation details (#1092): public (PUBLIC_ROUTES in app/_layout.tsx), read only, no sign-in. The
 * link is `/share#<token>`: the secret sits after `#`, which a browser never sends to a server, CDN or analytics, nor
 * in a Referer, so it stays out of their logs. The Car Feed fonts load first, as on the other public pages (FontGate).
 */
import React, { useEffect, useState } from "react";
import { Platform } from "react-native";

import { FontGate } from "@/src/redesign/auth/parts";
import { SharedValuation } from "@/src/redesign/share/SharedValuation";

const fromHash = () => (Platform.OS === "web" && typeof window !== "undefined" ? window.location.hash.slice(1) : "");

export default function SharedValuationEntry() {
  const [token, setToken] = useState(fromHash);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const changed = () => setToken(fromHash());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  return <FontGate><SharedValuation key={token} token={token} /></FontGate>;
}
