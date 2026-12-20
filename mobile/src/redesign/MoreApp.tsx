import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import LogOut from "lucide-react-native/icons/log-out";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useFeatures } from "@/src/utils/features";
import { Page } from "./Page";
import { NavIcon, type IconName } from "./NavIcon";
import { C, HOME } from "./tokens";
import { phone as p, PhoneCard } from "./Phone";
import { TYPE } from "./fonts";

type Tool = [string, string, string, IconName];
const tools: Tool[] = [
  ["history", "History", "View past valuations and outcomes", "history"],
  ["vin-reports", "VIN reports", "Order a report or view results", "vinReports"],
  ["suppliers", "Recon suppliers", "Manage suppliers and contact details", "phone"],
  ["external-dealers", "External dealers", "Buyers and outside sales", "user"],
  ["rewards", "Rewards", "Check points and redeem vouchers", "rewards"],
];

function Group({ title, rows, go }: { title: string; rows: Tool[]; go: (to: string) => void }) {
  return (
    <View style={{ gap: 9, marginTop: 10 }}>
      <Text
        accessibilityRole="header"
        style={[TYPE.textXs, { letterSpacing: 1.3, textTransform: "uppercase", color: HOME.hint }]}
      >
        {title}
      </Text>
      <PhoneCard>
        {rows.map(([path, label, caption, icon], i) => (
          <Pressable
            key={path}
            testID={`more-${path}`}
            accessibilityRole="link"
            onPress={() => go("/" + path)}
            style={({ pressed }) => [
              p.row,
              { paddingVertical: 6, opacity: pressed ? 0.7 : 1 },
              i < rows.length - 1 && [p.edge, { paddingBottom: 16 }],
            ]}
          >
            <View
              style={[p.icon, { borderRadius: 12, backgroundColor: path === "support" ? C.greenTint : HOME.base }]}
            >
              <NavIcon name={icon} size={20} color={path === "support" ? C.green : C.paper} />
            </View>
            <View style={p.grow}>
              <Text style={p.label}>{label}</Text>
              <Text style={p.meta}>{caption}</Text>
            </View>
            <NavIcon name="chevron" size={16} color={HOME.muted} />
          </Pressable>
        ))}
      </PhoneCard>
    </View>
  );
}

export function MoreApp() {
  const router = useRouter();
  return (
    <Page head={false} style={p.page} testID="more">
      <Text accessibilityRole="header" style={p.title}>
        More
      </Text>
      <MoreMenu go={(to) => router.push(to as never)} />
    </Page>
  );
}

/**
 * The More page's profile card, dealer tools and help centre. A car page's bar opens it in a sheet so the car's own
 * buttons stay in the bar (owner, 20 Dec 2026); `go` leaves for a row's page, and `leaving` runs before sign-out.
 */
export function MoreMenu({ go, leaving }: { go: (to: string) => void; leaving?: () => boolean }) {
  const { user, logout } = useAuth();
  const router = useRouter();
  const { rewards } = useFeatures();
  const acting = useActingDealership();
  const group = user?.dealer_group;
  const name =
    [user?.dealer_info?.first_name, user?.dealer_info?.last_name]
      .map((v) => v?.trim())
      .filter(Boolean)
      .join(" ") ||
    user?.name?.trim() ||
    "My profile";
  const dealer =
    (acting === "all"
      ? group?.name || "All dealerships"
      : group?.dealerships.find((d) => d.id === acting)?.name) ||
    user?.dealership?.name ||
    user?.company_info?.company_name;
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return (
    <>
      <PhoneCard>
        <View style={p.row}>
          <Pressable
            onPress={() => go("/profile")}
            accessibilityRole="link"
            testID="more-profile"
            style={[p.row, p.grow]}
          >
            <View
              style={[
                p.icon,
                {
                  width: 52,
                  height: 52,
                  borderRadius: 26,
                  overflow: "hidden",
                  backgroundColor: C.greenTint,
                  borderWidth: 1,
                  borderColor: HOME.actions.get.edge,
                },
              ]}
            >
              {user?.profile_pic ? (
                <Image source={{ uri: user.profile_pic }} style={{ width: 52, height: 52 }} />
              ) : (
                <Text style={[p.label, { color: C.green }]}>{initials}</Text>
              )}
            </View>
            <View style={[p.grow, { gap: 3 }]}>
              <Text style={p.label}>{name}</Text>
              {dealer ? <Text style={p.meta}>{dealer}</Text> : null}
              <Text style={[p.link, { color: C.green }]}>View profile ›</Text>
            </View>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            testID="more-sign-out"
            onPress={async () => {
              if (leaving && !leaving()) return;
              await logout();
              router.replace("/(auth)/login");
            }}
            style={{
              minHeight: 52,
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              borderLeftWidth: 1,
              borderLeftColor: HOME.edge,
              paddingLeft: 16,
            }}
          >
            <LogOut color={C.red} size={19} />
            <Text style={[TYPE.textXs, { color: C.red }]}>Sign out</Text>
          </Pressable>
        </View>
      </PhoneCard>
      <Group go={go} title="Dealer tools" rows={tools.filter(([path]) => path === "external-dealers" ? user?.role === "dealer" && (user.is_manager ?? user.is_pricing_agent) : path !== "rewards" || rewards)} />
      <Group
        go={go}
        title="Help centre"
        rows={[["support", "Support & FAQs", "Search guides or contact support", "help"]]}
      />
    </>
  );
}
