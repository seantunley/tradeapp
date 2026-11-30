import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Switch, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type Dealer } from "@/src/features/dealers/model";
import type { useDealersData } from "@/src/features/dealers/hooks/useDealersData";
import type { useDealerActions } from "@/src/features/dealers/hooks/useDealerActions";

/** Renders one dealer row with its permissions and actions. */
export function useDealerRow(prev: ReturnType<typeof useDealersData> & ReturnType<typeof useDealerActions>) {
  const {
    colors,
    styles,
    dealers,
    setEditing,
    setPhotoTarget,
    savingActiveId,
    resettingId,
    busyId,
    setInvitingDealership,
    removeDealer,
    restoreDealer,
    toggleActive,
    isManager,
    isCoverAgent,
    savingPricingAgentId,
    setPermission,
    promptResetPassword,
  } = prev;
  const renderItem = ({ item }: { item: Dealer }) => {
    const isArchived = !!item.archived_at;
    const isActive = !isArchived && item.active !== false;
    const statusColor = isArchived
      ? colors.textDisabled
      : isActive
      ? colors.primary
      : colors.danger;
    return (
      <View style={[styles.card, isArchived && styles.cardArchived]} testID={`dealer-card-${item.id}`}>
        <View style={styles.cardTop}>
          <View style={[styles.avatar, { borderColor: statusColor + "55" }]}>
            {item.profile_pic ? (
              <Image source={{ uri: item.profile_pic }} style={styles.avatarImg} />
            ) : (
              <Ionicons name="person" size={22} color={statusColor} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <View style={styles.nameRow}>
              <Text style={[styles.name, isArchived && { color: colors.textSecondary }]}>
                {item.dealer_info.first_name} {item.dealer_info.last_name}
              </Text>
              {isArchived ? (
                <View style={styles.archivedPill}>
                  <Text style={styles.archivedPillText}>ARCHIVED</Text>
                </View>
              ) : !isActive ? (
                <View style={styles.suspendPill}>
                  <Text style={styles.suspendPillText}>SUSPENDED</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.company}>{item.company_info.company_name}</Text>
            {item.dealer_info.job_title ? (
              <Text style={styles.jobTitleText} testID={`dealer-job-title-${item.id}`}>
                {item.dealer_info.job_title}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.meta}>
          <View style={styles.metaItem}>
            <Ionicons name="mail-outline" size={13} color={colors.textSecondary} />
            <Text style={styles.metaText}>{item.email}</Text>
          </View>
          {item.dealer_info.phone ? (
            <View style={styles.metaItem}>
              <Ionicons name="call-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.metaText}>{item.dealer_info.phone}</Text>
            </View>
          ) : null}
          <View style={styles.metaItem}>
            <Ionicons name="car-outline" size={13} color={colors.textSecondary} />
            <Text style={styles.metaText}>{item.submission_count} submissions</Text>
          </View>
          {(item.billable_count || 0) > 0 ? (
            <View style={styles.metaItem}>
              <Ionicons name="cash-outline" size={13} color={colors.neon} />
              <Text style={[styles.metaText, { color: colors.neon }]}>
                {item.billable_count} billable · R{item.billable_total_zar?.toFixed(2)}
              </Text>
            </View>
          ) : null}
          {(item.reward_balance || 0) > 0 || (item.reward_lifetime_earned || 0) > 0 ? (
            <View style={styles.metaItem}>
              <Ionicons name="ribbon-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.metaText}>
                <Text style={{ color: colors.text, fontWeight: "700" }}>
                  {item.reward_balance || 0} pts
                </Text>
                {(item.reward_lifetime_earned || 0) > 0
                  ? ` · ${item.reward_lifetime_earned} lifetime`
                  : ""}
              </Text>
            </View>
          ) : null}
          {item.referred_by ? (
            <View style={styles.metaItem} testID={`dealer-referred-by-${item.id}`}>
              <Ionicons name="ribbon-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.metaText} numberOfLines={1} ellipsizeMode="tail">
                Referred by{" "}
                <Text style={{ color: colors.text, fontWeight: "700" }}>
                  {item.referred_by.name}
                </Text>
                {item.referred_by.dealership ? `  ·  ${item.referred_by.dealership}` : ""}
                {item.referred_by.code ? `  ·  ${item.referred_by.code}` : ""}
              </Text>
            </View>
          ) : null}
          {isArchived && item.archived_at ? (
            <View style={styles.metaItem}>
              <Ionicons name="archive-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.metaText}>
                Archived {new Date(item.archived_at).toLocaleDateString()}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.actionsRow}>
          {isArchived ? (
            <TouchableOpacity
              testID={`dealer-restore-${item.id}`}
              style={[styles.actionBtn, styles.restoreBtn]}
              onPress={() => restoreDealer(item)}
              disabled={busyId === item.id}
            >
              {busyId === item.id ? (
                <ActivityIndicator size="small" color={colors.neon} />
              ) : (
                <>
                  <Ionicons name="refresh" size={16} color={colors.neon} />
                  <Text style={[styles.actionBtnText, { color: colors.neon }]}>Restore</Text>
                </>
              )}
            </TouchableOpacity>
          ) : (
            <>
              <View style={styles.activeCol}>
                <Text style={styles.activeLabel}>{isActive ? "ACTIVE" : "SUSPENDED"}</Text>
                {savingActiveId === item.id ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Switch
                    testID={`dealer-active-toggle-${item.id}`}
                    value={isActive}
                    onValueChange={(v) => toggleActive(item, v)}
                    trackColor={{ false: colors.border, true: colors.neon }}
                    thumbColor={isActive ? "#000" : colors.textSecondary}
                  />
                )}
              </View>
              <View style={styles.activeCol}>
                <Text style={styles.activeLabel}>MANAGER</Text>
                {savingPricingAgentId === item.id ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Switch
                    testID={`dealer-manager-toggle-${item.id}`}
                    value={isManager(item)}
                    onValueChange={(v) => setPermission(item, "is_manager", v)}
                    trackColor={{ false: colors.border, true: colors.primary }}
                    thumbColor={isManager(item) ? "#fff" : colors.textSecondary}
                  />
                )}
              </View>
              <View style={styles.activeCol}>
                <Text style={styles.activeLabel}>COVER AGENT</Text>
                {savingPricingAgentId === item.id ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Switch
                    testID={`dealer-cover-agent-toggle-${item.id}`}
                    value={isCoverAgent(item)}
                    onValueChange={(v) => setPermission(item, "is_cover_agent", v)}
                    trackColor={{ false: colors.border, true: colors.primary }}
                    thumbColor={isCoverAgent(item) ? "#fff" : colors.textSecondary}
                  />
                )}
              </View>
              <View style={{ flex: 1 }} />
              <TouchableOpacity
                testID={`dealer-edit-${item.id}`}
                style={styles.actionBtn}
                onPress={() => setEditing(item)}
              >
                <Ionicons name="create-outline" size={16} color={colors.text} />
                <Text style={styles.actionBtnText}>Edit</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID={`dealer-photos-${item.id}`}
                style={styles.actionBtn}
                onPress={() => setPhotoTarget(item)}
              >
                <Ionicons
                  name={item.profile_pic || item.cover_photo ? "images" : "images-outline"}
                  size={16}
                  color={colors.text}
                />
                <Text style={styles.actionBtnText}>Photos</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID={`dealer-reset-pw-${item.id}`}
                style={styles.actionBtn}
                onPress={() => promptResetPassword(item)}
                disabled={resettingId === item.id}
              >
                {resettingId === item.id ? (
                  <ActivityIndicator size="small" color={colors.text} />
                ) : (
                  <>
                    <Ionicons name="key-outline" size={16} color={colors.text} />
                    <Text style={styles.actionBtnText}>Reset PW</Text>
                  </>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                testID={`dealer-add-teammate-${item.id}`}
                style={styles.actionBtn}
                onPress={() => setInvitingDealership({ id: item.dealership_id ?? item.id, name: item.company_info.company_name })}
              >
                <Ionicons name="person-add-outline" size={16} color={colors.text} />
                <Text style={styles.actionBtnText}>Add User</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID={`remove-dealer-${item.id}`}
                style={[styles.actionBtn, styles.dangerBtn]}
                onPress={() => removeDealer(item)}
                disabled={busyId === item.id}
              >
                {busyId === item.id ? (
                  <ActivityIndicator size="small" color={colors.danger} />
                ) : (
                  <Ionicons
                    name={item.submission_count > 0 ? "archive-outline" : "trash-outline"}
                    size={16}
                    color={colors.danger}
                  />
                )}
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    );
  };
  const activeCount = dealers.filter((d) => !d.archived_at && d.active !== false).length;
  const suspendedCount = dealers.filter((d) => !d.archived_at && d.active === false).length;
  const archivedCount = dealers.filter((d) => !!d.archived_at).length;

  return {
    renderItem,
    activeCount,
    suspendedCount,
    archivedCount,
  };
}
