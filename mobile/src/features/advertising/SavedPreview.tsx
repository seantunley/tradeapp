import { useEffect, useState, type Ref } from "react";
import type { View } from "react-native";
import { apiFetch, listImageUri } from "@/src/api";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { useAdminUi } from "@/src/features/admin-shell/ui";
import type { Plan, Profile } from "./Controls";
import { PlacementPreview } from "./PlacementPreview";

async function resolveAsset(record?: Profile | Plan) {
  if (!record?.has_image) return null;
  let uri = listImageUri(record);
  if (!uri) {
    const { slot } = await apiFetch("/api/admin/ads/" + record.slot_number);
    if (slot.updated_at !== record.updated_at || !slot.image_base64) throw new Error("Asset changed");
    uri = slot.image_base64 as string;
  }
  return uri;
}

export function SavedPreview({ plan, profiles, ready, cardRef }: {
  plan: Plan; profiles: Profile[]; ready: (ready: boolean) => void; cardRef?: Ref<View>;
}) {
  const { s, c } = useAdminUi();
  const [assets, set] = useState<{ image: string | null; logo: string | null } | null>();
  const [loaded, mark] = useState({ image: false, logo: false });
  const profile = profiles.find(p => p.slot_number === plan.campaign.profile_id);
  useEffect(() => {
    let current = true;
    Promise.all([resolveAsset(plan), resolveAsset(profile)]).then(([image, logo]) => {
      if (current) set({ image, logo });
    }).catch(() => { if (current) set(null); });
    return () => { current = false; };
  }, [plan, profile]);

  // Wait for both rendered images. Resolving a signed URL doesn't mean the browser decoded it.
  const complete = !!assets && (!assets.image || loaded.image) && (!assets.logo || loaded.logo);
  useEffect(() => { ready(complete); }, [complete, ready]);

  if (assets === null) return <Text style={{ color: c.warn }}>Artwork unavailable. Refresh before reviewing.</Text>;
  return <>
    {!complete && <Text style={s.description}>Checking artwork…</Text>}
    {assets && <PlacementPreview creative={plan.campaign} placement={plan.campaign.placement} cardRef={cardRef}
      image={assets.image} logo={assets.logo} onArtworkError={() => set(null)}
      onArtworkLoad={part => mark(previous => ({ ...previous, [part]: true }))} />}
  </>;
}
