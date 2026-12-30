/** Find one live dealership by name (#1612): for accepting an applicant into it, and for moving a person to it. Reads
 * at most six matches from the dealer directory, and nothing until something is typed. */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Button, useAdminUi } from "../admin-shell/ui";
import { useRead, useSearch } from "./access";
import { SearchBox } from "./SearchBox";

export type PickedDealership = { id: string; name: string };
type Found = { dealerships: { id: string; name: string; province?: string | null; groups?: { name: string }[] }[]; next_after: string | null };

export function DealershipPicker({ value, onChange, exclude, disabled }: {
  value: PickedDealership | null;
  onChange: (picked: PickedDealership | null) => void;
  /** The dealership that can't be chosen, such as the one they are at now. */
  exclude?: string | null;
  disabled?: boolean;
}) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const q = useSearch(term);
  const { data, error } = useRead<Found>(q && !value ? "/api/admin/dealer-directory?status=active&limit=6&q=" + q : "");
  const muted = { color: c.textSecondary, fontSize: 13 };
  if (value) return <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }} testID="dealership-picked">
    <Text style={{ color: c.text, fontSize: 14, fontWeight: "600", flexGrow: 1 }}>{value.name}</Text>
    <Button size="small" label="Choose another" disabled={disabled} onPress={() => onChange(null)} />
  </View>;
  const found = (data?.dealerships ?? []).filter((d) => d.id !== exclude);
  return <View style={{ gap: 6 }}>
    <SearchBox hint="Search dealerships by name" value={term} set={setTerm} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text>
      : q && !data ? <Text style={muted}>Searching…</Text>
        : data && !found.length ? <Text style={muted}>No other switched-on dealership has that name.</Text> : null}
    {found.map((d) => <Pressable key={d.id} accessibilityRole="button" accessibilityLabel={"Choose " + d.name} disabled={disabled}
      testID={"dealership-pick-" + d.id} onPress={() => onChange({ id: d.id, name: d.name })}
      style={{ paddingVertical: 9, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: c.border, gap: 2 }}>
      <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{d.name}</Text>
      <Text style={muted}>{[d.province || "No province", ...(d.groups ?? []).map((g) => g.name)].join(" · ")}</Text>
    </Pressable>)}
    {data?.next_after ? <Text style={muted}>More match. Type more of the name.</Text> : null}
  </View>;
}
