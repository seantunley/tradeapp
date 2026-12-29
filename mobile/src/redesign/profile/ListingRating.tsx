/** Which AutoTrader dealers this person's market listings come from (#1604): saved to their account, for every car. */
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { listingRatingChanged } from "@/src/features/vehicle/listingRating";
import { phone as p } from "../Phone";
import { C } from "../tokens";
import { Btn, Seg } from "../ui";

const PATH = "/api/live-listings/preferences";
const OPTIONS = [
  { key: "0", label: "All dealers" }, { key: "3", label: "3 stars or more" }, { key: "4", label: "4 stars or more" },
];
type Saved = { autotrader_rating: number };

export function ListingRating() {
  const [value, setValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    apiFetch(PATH).then((r: Saved) => { if (live) { setValue(String(r.autotrader_rating)); setError(null); } },
      () => { if (live) setError("load"); });
    return () => { live = false; };
  }, [attempt]);

  const choose = async (next: string) => {
    if (saving || value === null || next === value) return;
    setSaving(true);
    setError(null);
    setValue(next);
    try {
      await apiFetch(PATH, { method: "PUT", body: JSON.stringify({ autotrader_rating: Number(next) }) });
      listingRatingChanged();
    } catch {
      setValue(value); // silent-ok: said below, and the choice goes back to what is saved
      setError("save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[p.edge, { gap: 8, paddingVertical: 12 }]} testID="profile-listing-rating">
      <Text style={p.label}>AutoTrader dealer rating</Text>
      <Text style={p.meta}>Choose which dealers’ adverts you see in market listings, for every vehicle. All dealers includes sellers without a rating. The market estimate always uses 3 stars or more.</Text>
      {error === "load" ? (
        <View style={p.row}>
          <Text accessibilityRole="alert" style={[p.meta, p.grow]}>Couldn’t load this setting.</Text>
          <Btn small label="Retry" onPress={() => setAttempt((n) => n + 1)} testID="listing-rating-retry" />
        </View>
      ) : <Seg options={OPTIONS} value={value} onChange={choose} testID="listing-rating" />}
      {error === "save" ? <Text accessibilityRole="alert" style={[p.meta, { color: C.amber }]}>Couldn’t save this setting. Try again.</Text> : null}
    </View>
  );
}
