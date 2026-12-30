import { useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { AdminDetailsDialog } from "@/src/features/admin-users/AdminDetailsDialog";
import { Ionicons } from "@expo/vector-icons";
import { useFeatures } from "@/src/utils/features";
import type { ProfileVM } from "@/src/features/profile/useProfile";

/** Profile, dealership, settings and sign-out (phone and narrow web). */
export function ProfilePhone({ view }: { view: ProfileVM }) {
  const { rewards: rewardsOn } = useFeatures(); // the rewards module (#440)
  const [detailsOpen, setDetailsOpen] = useState(false);
  const {
    user,
    styles,
    colors,
    referralCode,
    referredBy,
    handleShare,
    sharing,
    mode,
    toggle,
    setInvoiceOpen,
    invoiceLoading,
    dealership,
    invoiceDownloading,
    downloadInvoicePdf,
    handleLogout,
    setDeleteAccountOpen,
  } = view;
  if (!user) return null; // the profile screen renders nothing until the user is loaded
  return (
    <>
        {/* WhatsApp Business-style banner: cover photo + overlaid profile pic.
            On desktop we need TWO wrappers — an outer positioning wrapper
            (no overflow) so the avatar can hang below the banner, and an
            inner clip wrapper with border-radius + overflow:hidden that
            constrains the cover image only. Otherwise the avatar gets
            clipped by the rounded banner. */}
        <View style={styles.banner}>
          <View style={styles.coverClip}>
            {user.cover_photo ? (
              <Image
                source={{ uri: user.cover_photo }}
                style={styles.coverImg}
                resizeMode="cover"
                testID="profile-cover-img"
              />
            ) : (
              <View style={styles.coverPlaceholder}>
                <Ionicons name="business-outline" size={36} color={colors.textDisabled} />
                <Text style={styles.placeholderText}>NO COVER PHOTO</Text>
              </View>
            )}
          </View>
          <View style={styles.avatarWrap}>
            {user.profile_pic ? (
              <Image source={{ uri: user.profile_pic }} style={styles.avatarImg} testID="profile-avatar-img" />
            ) : (
              <View style={styles.avatar}>
                <Ionicons
                  name={user.role === "admin" ? "shield-checkmark" : "person"}
                  size={44}
                  color={colors.primary}
                />
              </View>
            )}
          </View>
        </View>

        <View style={styles.identity}>
          <Text style={styles.name} testID="profile-name">
            {user.dealer_info?.first_name} {user.dealer_info?.last_name}
          </Text>
          {user.dealer_info?.job_title ? (
            <Text style={styles.jobTitle} testID="profile-job-title">
              {user.dealer_info.job_title}
            </Text>
          ) : null}
          <Text style={styles.email}>{user.email}</Text>
          <View style={styles.roleBadge}>
            <Text style={styles.roleText}>{user.role.toUpperCase()}</Text>
          </View>
        </View>

        {/* An admin's own name and mobile number, as from their name in the cockpit's menu (#1611). */}
        {user.role === "admin" ? (
          <View style={styles.section}>
            <View style={styles.invoiceHeaderRow}>
              <Text style={styles.sectionTitle}>My details</Text>
              <TouchableOpacity
                style={[styles.invoiceEditBtn, { minHeight: 44, paddingHorizontal: 16 }]}
                onPress={() => setDetailsOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Edit my details"
                testID="profile-my-details"
              >
                <Ionicons name="create-outline" size={14} color={colors.textSecondary} />
                <Text style={styles.invoiceEditBtnText}>Edit</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Mobile number</Text>
              <Text style={styles.rowValue}>{user.dealer_info?.phone || "Not set"}</Text>
            </View>
            {detailsOpen ? <AdminDetailsDialog onClose={() => setDetailsOpen(false)} /> : null}
          </View>
        ) : null}

        {user.role === "dealer" ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Your role</Text>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Job Title</Text>
              <View style={styles.rowValueGroup}>
                <Text
                  style={styles.rowValue}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {user.dealer_info?.job_title || (
                    <Text style={{ color: colors.textDisabled }}>Not set</Text>
                  )}
                </Text>
                <Ionicons
                  name="lock-closed-outline"
                  size={14}
                  color={colors.textDisabled}
                />
              </View>
            </View>
          </View>
        ) : null}

        {user.role === "dealer" && user.company_info ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Company</Text>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Company</Text>
              <Text style={styles.rowValue}>{user.company_info.company_name}</Text>
            </View>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Address</Text>
              <Text style={styles.rowValue}>{user.company_info.company_address}</Text>
            </View>
            {user.dealer_info?.phone ? (
              <View style={styles.row}>
                <Text style={styles.rowLabel}>Phone</Text>
                <Text style={styles.rowValue}>{user.dealer_info.phone}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Company Invoice Details — un-branded PDF the dealer can hand to
            suppliers / customers. Deliberately separate from the Company
            section above so the "invoice-safe" nature is obvious. */}
        {user.role === "dealer" ? (
          <View style={styles.section}>
            <View style={styles.invoiceHeaderRow}>
              <Text style={styles.sectionTitle}>Company Invoice Details</Text>
              <TouchableOpacity
                style={styles.invoiceEditBtn}
                onPress={() => setInvoiceOpen(true)}
                disabled={invoiceLoading}
                testID="profile-invoice-edit"
              >
                <Ionicons name="create-outline" size={14} color={colors.textSecondary} />
                <Text style={styles.invoiceEditBtnText}>Edit</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.hintText}>
              A clean, un-branded PDF summary of your company&apos;s invoicing
              details (address, VAT, banking, contact). Send it to suppliers
              or customers who need your details on file.
            </Text>
            {/* Quick preview of what will render — surfaces empty state gently */}
            <View style={styles.invoicePreviewCard}>
              <Text style={styles.invoicePreviewCompany}>
                {dealership?.name || user.company_info?.company_name || "Your company"}
              </Text>
              {dealership?.contact_email ? (
                <Text style={styles.invoicePreviewMeta}>{dealership.contact_email}</Text>
              ) : null}
              {dealership?.bank_name ? (
                <Text style={styles.invoicePreviewMeta}>
                  {dealership.bank_name}
                  {dealership.bank_account_no ? ` · Acct ${dealership.bank_account_no}` : ""}
                </Text>
              ) : (
                <Text style={styles.invoicePreviewEmpty}>
                  No banking details added yet — tap Edit to add them.
                </Text>
              )}
            </View>
            <TouchableOpacity
              style={[styles.downloadInvoiceBtn, invoiceDownloading && { opacity: 0.6 }]}
              onPress={downloadInvoicePdf}
              disabled={invoiceDownloading}
              testID="profile-download-invoice-details"
            >
              {invoiceDownloading ? (
                <TradeAppLoading size="small" color={colors.onPrimary} />
              ) : (
                <Ionicons name="document-text-outline" size={16} color={colors.onPrimary} />
              )}
              <Text style={styles.downloadInvoiceBtnText}>
                {invoiceDownloading ? "Preparing…" : "Download Company Invoice Details"}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {user.role === "dealer" ? (
          <View style={styles.hintBox}>
            <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
            <Text style={styles.hintText}>
              Your profile details, job title, photos and dealership branding are managed by TradeApp. Please contact your TradeApp administrator to request any changes.
            </Text>
          </View>
        ) : null}

        {/* Share TradeAPP — dealer-only referral code + native share sheet.
            Every referred dealer earns THEIR referrer a matching TradeAPP
            Reward point for every point they earn — indefinitely. */}
        {user.role === "dealer" && referralCode ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Share TradeApp</Text>
            <Text style={styles.hintText}>
              {rewardsOn
                ? "Invite another dealer to TradeApp. When they're onboarded and earn a TradeApp Rewards point, you earn one too — for the lifetime of their account."
                : "Invite another dealer to TradeApp with your code."}
            </Text>
            {referredBy ? (
              <View style={styles.referredByRow} testID="profile-referred-by">
                <Ionicons name="ribbon" size={14} color={colors.textSecondary} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.referredByLabel}>REFERRED BY</Text>
                  <Text style={styles.referredByName} numberOfLines={1} ellipsizeMode="tail">
                    {referredBy.name}
                    {referredBy.dealership ? `  ·  ${referredBy.dealership}` : ""}
                  </Text>
                  {referredBy.code ? (
                    <Text style={styles.referredByCode}>Code: {referredBy.code}</Text>
                  ) : null}
                </View>
              </View>
            ) : null}
            <View style={styles.referralCodeRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.referralCodeLabel}>YOUR REFERRAL CODE</Text>
                <Text style={styles.referralCodeValue} selectable testID="referral-code-value">
                  {referralCode}
                </Text>
              </View>
              <TouchableOpacity
                onPress={handleShare}
                style={styles.shareBtn}
                testID="share-fourbuy-btn"
                disabled={sharing}
                accessibilityLabel="Share TradeApp with a dealer"
              >
                <Ionicons name="share-outline" size={16} color={colors.onPrimary} />
                <Text style={styles.shareBtnText}>Share</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* Appearance / theme toggle */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Appearance</Text>
          <View style={styles.themeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.themeLabel}>Theme</Text>
              <Text style={styles.themeSub}>
                {mode === "dark"
                  ? "Night mode is on — dark backgrounds, light text."
                  : "Day mode is on — light backgrounds, dark text."}
              </Text>
            </View>
            <View style={styles.themeToggleGroup}>
              <TouchableOpacity
                testID="theme-toggle-dark"
                onPress={() => { if (mode !== "dark") toggle(); }}
                style={[
                  styles.themeToggleBtn,
                  mode === "dark" && styles.themeToggleBtnActive,
                ]}
                accessibilityLabel="Enable dark (night) mode"
              >
                <Ionicons
                  name="moon"
                  size={16}
                  color={mode === "dark" ? colors.onPrimary : colors.textSecondary}
                />
                <Text
                  style={[
                    styles.themeToggleText,
                    mode === "dark" && styles.themeToggleTextActive,
                  ]}
                >
                  Night
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="theme-toggle-light"
                onPress={() => { if (mode !== "light") toggle(); }}
                style={[
                  styles.themeToggleBtn,
                  mode === "light" && styles.themeToggleBtnActive,
                ]}
                accessibilityLabel="Enable light (day) mode"
              >
                <Ionicons
                  name="sunny"
                  size={16}
                  color={mode === "light" ? colors.onPrimary : colors.textSecondary}
                />
                <Text
                  style={[
                    styles.themeToggleText,
                    mode === "light" && styles.themeToggleTextActive,
                  ]}
                >
                  Day
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Constrained-width footer stack — Notifications, Sign Out,
            Danger Zone. Wraps them in the same `maxWidth: 720`
            container the identity/referral/appearance cards use so
            everything below the Appearance card lines up flush on
            wide screens. Nothing else changed — the child components
            keep their own paddings and dividers. */}
        <View style={styles.footerStack}>
          {/* Push notification preferences — per-type opt-in toggles.
              Only useful for dealers (admins have their own console);
              hide from admin to keep the screen focused. */}
          {user?.role !== "admin" ? (
            <NotificationPreferencesSection colors={colors} />
          ) : null}

          <SecuritySection colors={colors} />

          <TouchableOpacity
            testID="logout-button"
            style={styles.logoutBtn}
            onPress={handleLogout}
          >
            <Ionicons name="log-out-outline" size={20} color={colors.danger} />
            <Text style={styles.logoutText}>Sign Out</Text>
          </TouchableOpacity>

          {/* Danger Zone — spaced well below the Sign Out button, with
              its own labeled block and a low-emphasis text link (not a
              full-width button) so it can't be misfired-tapped by a
              dealer who was going for Sign Out. Apple / Google Play
              require an in-app self-deletion path; we soft-delete with
              a 30-day recovery window. Admins are blocked at the API
              layer so we simply hide the section for them. */}
          {user?.role !== "admin" ? (
            <View style={styles.dangerZone}>
              <View style={styles.dangerZoneDivider} />
              <Text style={styles.dangerZoneHeader}>DANGER ZONE</Text>
              <Text style={styles.dangerZoneBody}>
                Your account is deactivated immediately. TradeApp retains your dealership records for legal and auditing purposes. Contact <Text style={{ fontWeight: "700" }}>dave@fourbuy.co.za</Text> if you just need to update your details.
              </Text>
              <TouchableOpacity
                testID="delete-account-button"
                style={styles.deleteAccountLink}
              onPress={() => setDeleteAccountOpen(true)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Ionicons name="trash-outline" size={13} color="#B91C1C" />
              <Text style={styles.deleteAccountLinkText}>Delete my account</Text>
            </TouchableOpacity>
          </View>
          ) : null}
        </View>
          </>
  );
}
