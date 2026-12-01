import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, SectionList, RefreshControl, ActivityIndicator, Modal, ScrollView, TextInput, Switch, Platform, KeyboardAvoidingView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import ScreenBackButton from "@/src/components/ScreenBackButton";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import DealerPhotosModal from "@/src/components/DealerPhotosModal";
import BrandLogo from "@/src/components/BrandLogo";
import EditDealershipDetailsModal from "@/src/components/EditDealershipDetailsModal";
import { EditDealerModal } from "@/src/features/dealers/EditDealerModal";
import { useDealers } from "@/src/features/dealers/useDealers";
import { CreateDealershipModal } from "@/src/features/dealers/sections/CreateDealershipModal";
import { InviteUserModal } from "@/src/features/dealers/sections/InviteUserModal";
import { DealerList } from "@/src/features/dealers/sections/DealerList";
import { DealerGroupsModal } from "@/src/features/dealers/sections/DealerGroupsModal";
import { useState } from "react";

export default function Dealers() {
  const view = useDealers();
  const [groupsOpen, setGroupsOpen] = useState(false);
  const {
    styles,
    dealers,
    archivedCount,
    activeCount,
    suspendedCount,
    showArchived,
    setNewDealershipError,
    setNewDealershipForm,
    setCreatingDealership,
    setLoading,
    setShowArchived,
    colors,
    setEditingDealership,
    load,
    editing,
    setEditing,
    setDealers,
    editingDealership,
    photoTarget,
    setPhotoTarget,
  } = view;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScreenBackButton />
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Manage Dealers</Text>
            <Text style={styles.headerSub}>
              {dealers.length - archivedCount} registered · {activeCount} active
              {suspendedCount > 0 ? ` · ${suspendedCount} suspended` : ""}
              {showArchived && archivedCount > 0 ? ` · ${archivedCount} archived` : ""}
            </Text>
          </View>
          <BrandLogo size="sm" linkToHome />
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity
            testID="dealers-new-dealership-btn"
            onPress={() => {
              setNewDealershipError(null);
              setNewDealershipForm({
                name: "", address: "", company_reg_no: "", vat_no: "",
                accounts_contact_name: "", accounts_contact_phone: "", accounts_contact_email: "",
              });
              setCreatingDealership(true);
            }}
            style={[
              styles.archTgl,
              styles.newDealershipBtn,
              // Web admin cockpit CTA parity with Batch A/B/C1 — ivory
              // ground instead of success-green (which COCKPIT_PALETTE
              // reserves for "status: active" semantics).
              Platform.OS === "web" && { backgroundColor: "#F6F6F4", borderColor: "#F6F6F4" },
            ]}
          >
            <Ionicons name="add-circle" size={14} color="#000" />
            <Text style={[styles.archTglText, styles.archTglTextActive]}>New Dealership</Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="dealers-groups-btn"
            onPress={() => setGroupsOpen(true)}
            style={[styles.archTgl, Platform.OS === "web" && { backgroundColor: "#F6F6F4", borderColor: "#F6F6F4" }]}
          >
            <Ionicons name="git-network-outline" size={14} color="#000" />
            <Text style={[styles.archTglText, styles.archTglTextActive]}>Dealer groups</Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="dealers-toggle-archived"
            onPress={() => {
              setLoading(true);
              setShowArchived((v) => !v);
            }}
            style={[
              styles.archTgl,
              showArchived && styles.archTglActive,
              Platform.OS === "web" && showArchived && { backgroundColor: "#F6F6F4", borderColor: "#F6F6F4" },
            ]}
          >
            <Ionicons
              name={showArchived ? "eye" : "eye-off"}
              size={14}
              color={showArchived ? "#000" : colors.textSecondary}
            />
            <Text style={[styles.archTglText, showArchived && styles.archTglTextActive]}>
              {showArchived ? "Showing archived" : "Show archived"}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
      <DealerList view={view} />
      <DealerGroupsModal visible={groupsOpen} onClose={() => setGroupsOpen(false)}
        dealerships={view.allDealerships} dealers={dealers.filter((d) => !d.archived_at)} />

      <EditDealerModal
        dealer={editing}
        onClose={() => setEditing(null)}
        onSaved={(fresh) => {
          setDealers((prev) => prev.map((d) => (d.id === fresh.id ? { ...d, ...fresh } : d)));
          setEditing(null);
        }}
      />

      {/* Edit DEALERSHIP details (name, address, VAT, accounts contact).
          Reused shared component — same modal shown in the Billing
          Cockpit. */}
      <EditDealershipDetailsModal
        open={!!editingDealership}
        onClose={() => setEditingDealership(null)}
        dealership={editingDealership ? { id: editingDealership.id, name: editingDealership.name } : null}
        onSaved={() => { load(showArchived); }}
      />

      {/* Add-user-to-existing-dealership modal (admin only). All users of a
          dealership are equal — they share submissions & billing. */}
      <InviteUserModal view={view} />

      {/* Create-new-dealership modal — admin-only quick onboarding. On success
          we immediately open the Add-User modal for the freshly-created
          dealership so the whole "new dealership + first user" flow feels
          like a single step. */}
      <CreateDealershipModal view={view} />

      <DealerPhotosModal
        dealer={
          photoTarget
            ? {
                id: photoTarget.id,
                name: `${photoTarget.dealer_info.first_name} ${photoTarget.dealer_info.last_name}`,
                profile_pic: photoTarget.profile_pic,
                cover_photo: photoTarget.cover_photo,
              }
            : null
        }
        onClose={() => setPhotoTarget(null)}
        onSaved={(fresh) => {
          setDealers((prev) =>
            prev.map((d) =>
              d.id === fresh.id
                ? { ...d, profile_pic: fresh.profile_pic, cover_photo: fresh.cover_photo }
                : d
            )
          );
          setPhotoTarget(null);
        }}
      />
    </SafeAreaView>
  );
}

