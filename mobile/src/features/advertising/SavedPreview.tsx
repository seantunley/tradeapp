import { useEffect, useState, type Ref } from "react";
import { Image, View } from "react-native";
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
  await Image.getSize(uri);
  return uri;
}

export function SavedPreview({ plan, profiles, ready, cardRef }: {
  plan: Plan; profiles: Profile[]; ready: (ready: boolean) => void; cardRef?: Ref<View>;
}) {
  const { s, c } = useAdminUi();
  const [assets, set] = useState<(string | null)[]>();
  const profile = profiles.find(p => p.slot_number === plan.campaign.profile_id);
  useEffect(() => {
    let current = true;
    Promise.all([resolveAsset(plan), resolveAsset(profile)]).then(data => {
      if (current) { set(data); ready(true); }
    }).catch(() => { if (current) set([]); });
    return () => { current = false; };
  }, [plan, profile, ready]);
  if (!assets) return <Text style={s.description}>Checking artwork…</Text>;
  if (!assets.length) return <Text style={{ color: c.warn }}>Artwork unavailable. Refresh before reviewing.</Text>;
  return <PlacementPreview creative={plan.campaign} placement={plan.campaign.placement} cardRef={cardRef}
    image={assets[0]} logo={assets[1]} />;
}
