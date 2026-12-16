import React, { useEffect } from "react";
import { View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Asset } from "expo-asset";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Moon from "lucide-react-native/icons/moon";
import Sun from "lucide-react-native/icons/sun";
import { useTheme } from "@/src/theme/ThemeContext";
import { useCockpitColors } from "@/src/theme/cockpit";
import { sastLocaleDateString } from "@/src/utils/sast";
import { NAV_GROUPS, type AdminDestination } from "./nav";
import { Button, useNow } from "./ui";

export function AdminBar({ active }: { active: AdminDestination }) {
  const { mode, toggle } = useTheme();
  const c = useCockpitColors();
  const now = useNow();
  const group = NAV_GROUPS.find(g => g.items.some(i => i.key === active));
  const page = group?.items.find(item => item.key === active);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const face = document.createElement("style");
    const url = Asset.fromModule(require("../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
    face.textContent = `@font-face{font-family:AdminSans;src:url("${url}") format("woff2");font-weight:400 900;font-display:swap}
      #trade-admin :focus-visible { outline:2px solid ${c.info};outline-offset:-2px }
      #trade-admin * { scrollbar-width:thin; scrollbar-color:${c.borderLight} transparent }`;
    document.head.appendChild(face);
    return () => face.remove();
  }, [c.info, c.borderLight]);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 32, minHeight: 62,
      backgroundColor: c.paper, borderBottomWidth: 1, borderColor: c.border }}>
      <Text style={{ color: c.textSecondary, fontSize: 13 }}>Administration</Text>
      <ChevronRight size={14} color={c.textDisabled} />
      <Text style={{ color: c.textSecondary, fontSize: 13 }}>{group?.label}</Text>
      <ChevronRight size={14} color={c.textDisabled} />
      <Text testID="admin-current-page" numberOfLines={1} style={{ flex: 1, color: c.text, fontSize: 13, fontWeight: "600" }}>
        {page?.label}
      </Text>
      <CalendarDays size={16} color={c.textSecondary} />
      <Text style={{ color: c.textSecondary, fontSize: 13, marginRight: 10 }}>
        {sastLocaleDateString(new Date(now), "en-ZA", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
      </Text>
      <Button testID="admin-theme-toggle" icon={mode === "light" ? Moon : Sun}
        accessibilityLabel={mode === "light" ? "Dark mode" : "Light mode"} onPress={toggle} />
    </View>
  );
}
