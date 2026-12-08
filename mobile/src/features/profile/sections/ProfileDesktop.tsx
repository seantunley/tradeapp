import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image, ActivityIndicator } from "react-native";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { Ionicons } from "@expo/vector-icons";
import { useFeatures } from "@/src/utils/features";
import { webDesktopStyles } from "@/src/features/profile/styles";
import type { ProfileVM } from "@/src/features/profile/useProfile";

/** Two-column dealer profile (desktop web). */
export function ProfileDesktop({ view }: { view: ProfileVM }) {
  const { rewards: rewardsOn } = useFeatures(); // the rewards module (#440)
  const {
    user,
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
    <View style={webDesktopStyles.pageMax}>
            <View style={webDesktopStyles.gridWrap}>
              {/* ───── LEFT COLUMN ───── */}
              <View style={webDesktopStyles.col}>
                {/* IDENTITY CARD */}
                <View style={webDesktopStyles.card} testID="profile-identity-card-web">
                  <View style={webDesktopStyles.coverClip}>
                    {user.cover_photo ? (
                      <Image source={{ uri: user.cover_photo }} style={webDesktopStyles.coverImg} resizeMode="cover" testID="profile-cover-img-web" />
                    ) : (
                      <View style={webDesktopStyles.coverPlaceholder}>
                        <Ionicons name="business-outline" size={40} color="#4A4D53" />
                        <Text style={webDesktopStyles.coverPlaceholderText}>NO COVER PHOTO</Text>
                      </View>
                    )}
                  </View>
                  <View style={webDesktopStyles.identityRow}>
                    <View style={webDesktopStyles.avatarWrapWeb}>
                      {user.profile_pic ? (
                        <Image source={{ uri: user.profile_pic }} style={webDesktopStyles.avatarImgWeb} testID="profile-avatar-img-web" />
                      ) : (
                        <View style={webDesktopStyles.avatarFallbackWeb}>
                          <Ionicons name="person" size={44} color={colors.primary} />
                        </View>
                      )}
                    </View>
                    <View style={webDesktopStyles.identityCopy}>
                      <Text style={webDesktopStyles.identityName} testID="profile-name-web">
                        {user.dealer_info?.first_name} {user.dealer_info?.last_name}
                      </Text>
                      {user.dealer_info?.job_title ? (
                        <Text style={webDesktopStyles.identityJob} testID="profile-job-title-web">
                          {user.dealer_info.job_title}
                        </Text>
                      ) : null}
                      <Text style={webDesktopStyles.identityEmail}>{user.email}</Text>
                      <View style={webDesktopStyles.roleBadgeWeb}>
                        <Text style={webDesktopStyles.roleBadgeTextWeb}>{user.role.toUpperCase()}</Text>
                      </View>
                    </View>
                  </View>
                  <View style={webDesktopStyles.divider} />
                  <Text style={webDesktopStyles.sectionHeading}>Your role</Text>
                  <View style={webDesktopStyles.lockedRow}>
                    <Text style={webDesktopStyles.lockedLabel}>Job Title</Text>
                    <View style={webDesktopStyles.lockedValueWrap}>
                      <Text style={webDesktopStyles.lockedValue} numberOfLines={1}>
                        {user.dealer_info?.job_title || "Not set"}
                      </Text>
                      <Ionicons name="lock-closed-outline" size={14} color="#6B6E74" />
                    </View>
                  </View>
                  <View style={webDesktopStyles.hintBoxWeb}>
                    <Ionicons name="information-circle-outline" size={16} color="#B5B8BE" />
                    <Text style={webDesktopStyles.hintBoxText}>
                      Your profile details, job title, photos and dealership branding are managed by TradeAPP. Please contact your TradeAPP administrator to request any changes.
                    </Text>
                  </View>
                </View>

                {/* SHARE TRADEAPP CARD */}
                {referralCode ? (
                  <View style={webDesktopStyles.card} testID="profile-share-card-web">
                    <View style={webDesktopStyles.cardHead}>
                      <Ionicons name="share-social-outline" size={18} color="#F5F5F5" />
                      <Text style={webDesktopStyles.cardHeadText}>Share TradeAPP</Text>
                    </View>
                    <Text style={webDesktopStyles.cardBody}>
                      {rewardsOn
                ? "Invite another dealer to TradeAPP. When they're onboarded and earn a TradeAPP Rewards point, you earn one too — for the lifetime of their account."
                : "Invite another dealer to TradeAPP with your code."}
                    </Text>
                    {referredBy ? (
                      <View style={webDesktopStyles.referredByRowWeb} testID="profile-referred-by-web">
                        <Ionicons name="ribbon" size={14} color="#B5B8BE" />
                        <View style={{ flex: 1 }}>
                          <Text style={webDesktopStyles.referralEyebrow}>REFERRED BY</Text>
                          <Text style={webDesktopStyles.referredByName} numberOfLines={1}>
                            {referredBy.name}{referredBy.dealership ? `  ·  ${referredBy.dealership}` : ""}
                          </Text>
                          {referredBy.code ? <Text style={webDesktopStyles.referredByCode}>Code: {referredBy.code}</Text> : null}
                        </View>
                      </View>
                    ) : null}
                    <View style={webDesktopStyles.referralCodeRowWeb}>
                      <View style={webDesktopStyles.referralPill}>
                        <Text style={webDesktopStyles.referralEyebrow}>YOUR REFERRAL CODE</Text>
                        <Text style={webDesktopStyles.referralCodeBig} selectable testID="referral-code-value-web">
                          {referralCode}
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={handleShare}
                        style={webDesktopStyles.primaryBtnWhite}
                        testID="share-fourbuy-btn-web"
                        disabled={sharing}
                        accessibilityLabel="Share TradeAPP with a dealer"
                      >
                        <Ionicons name="share-outline" size={16} color="#0D0F11" />
                        <Text style={webDesktopStyles.primaryBtnWhiteText}>Share</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}

                {/* APPEARANCE CARD */}
                <View style={webDesktopStyles.card} testID="profile-appearance-card-web">
                  <View style={webDesktopStyles.cardHead}>
                    <Ionicons name="desktop-outline" size={18} color="#F5F5F5" />
                    <Text style={webDesktopStyles.cardHeadText}>Appearance</Text>
                  </View>
                  <Text style={webDesktopStyles.themeSubHead}>Theme</Text>
                  <Text style={webDesktopStyles.cardBody}>
                    {mode === "dark"
                      ? "Night mode is on — dark backgrounds, light text."
                      : "Day mode is on — light backgrounds, dark text."}
                  </Text>
                  <View style={webDesktopStyles.themeSegmented}>
                    <TouchableOpacity
                      testID="theme-toggle-dark-web"
                      onPress={() => { if (mode !== "dark") toggle(); }}
                      style={[webDesktopStyles.themeSegBtn, mode === "dark" && webDesktopStyles.themeSegBtnActive]}
                      accessibilityLabel="Enable dark (night) mode"
                    >
                      <Ionicons name="moon" size={16} color={mode === "dark" ? "#0D0F11" : "#B5B8BE"} />
                      <Text style={[webDesktopStyles.themeSegText, mode === "dark" && webDesktopStyles.themeSegTextActive]}>Night</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      testID="theme-toggle-light-web"
                      onPress={() => { if (mode !== "light") toggle(); }}
                      style={[webDesktopStyles.themeSegBtn, mode === "light" && webDesktopStyles.themeSegBtnActive]}
                      accessibilityLabel="Enable light (day) mode"
                    >
                      <Ionicons name="sunny" size={16} color={mode === "light" ? "#0D0F11" : "#B5B8BE"} />
                      <Text style={[webDesktopStyles.themeSegText, mode === "light" && webDesktopStyles.themeSegTextActive]}>Day</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>

              {/* ───── RIGHT COLUMN ───── */}
              <View style={webDesktopStyles.col}>
                {/* COMPANY CARD */}
                {user.company_info ? (
                  <View style={webDesktopStyles.card} testID="profile-company-card-web">
                    <View style={webDesktopStyles.cardHead}>
                      <Ionicons name="business-outline" size={18} color="#F5F5F5" />
                      <Text style={webDesktopStyles.cardHeadText}>Company</Text>
                    </View>
                    <View style={webDesktopStyles.kvRow}>
                      <Text style={webDesktopStyles.kvLabel}>Company</Text>
                      <Text style={webDesktopStyles.kvValue}>{user.company_info.company_name}</Text>
                    </View>
                    <View style={webDesktopStyles.kvRow}>
                      <Text style={webDesktopStyles.kvLabel}>Address</Text>
                      <Text style={webDesktopStyles.kvValue}>{user.company_info.company_address}</Text>
                    </View>
                    {user.dealer_info?.phone ? (
                      <View style={webDesktopStyles.kvRow}>
                        <Text style={webDesktopStyles.kvLabel}>Phone</Text>
                        <Text style={webDesktopStyles.kvValue}>{user.dealer_info.phone}</Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}

                {/* COMPANY INVOICE DETAILS CARD */}
                <View style={webDesktopStyles.card} testID="profile-invoice-card-web">
                  <View style={webDesktopStyles.cardHeadRow}>
                    <View style={webDesktopStyles.cardHead}>
                      <Ionicons name="document-text-outline" size={18} color="#F5F5F5" />
                      <Text style={webDesktopStyles.cardHeadText}>Company Invoice Details</Text>
                    </View>
                    <TouchableOpacity
                      style={webDesktopStyles.editPill}
                      onPress={() => setInvoiceOpen(true)}
                      disabled={invoiceLoading}
                      testID="profile-invoice-edit-web"
                    >
                      <Ionicons name="create-outline" size={14} color="#0D0F11" />
                      <Text style={webDesktopStyles.editPillText}>Edit</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={webDesktopStyles.cardBody}>
                    A clean, un-branded PDF summary of your company&apos;s invoicing details (address, VAT, banking, contact). Send it to suppliers or customers who need your details on file.
                  </Text>
                  <View style={webDesktopStyles.invoiceInnerCard}>
                    <Text style={webDesktopStyles.invoiceCompanyName}>
                      {dealership?.name || user.company_info?.company_name || "Your company"}
                    </Text>
                    {dealership?.contact_email ? (
                      <Text style={webDesktopStyles.invoiceMeta}>{dealership.contact_email}</Text>
                    ) : null}
                    {dealership?.bank_name ? (
                      <Text style={webDesktopStyles.invoiceMeta}>
                        {dealership.bank_name}
                        {dealership.bank_account_no ? ` · Acct ${dealership.bank_account_no}` : ""}
                      </Text>
                    ) : (
                      <Text style={webDesktopStyles.invoiceEmpty}>
                        No banking details added yet — tap Edit to add them.
                      </Text>
                    )}
                  </View>
                  <TouchableOpacity
                    style={[webDesktopStyles.primaryBtnWhiteBlock, invoiceDownloading && { opacity: 0.6 }]}
                    onPress={downloadInvoicePdf}
                    disabled={invoiceDownloading}
                    testID="profile-download-invoice-details-web"
                  >
                    {invoiceDownloading ? (
                      <ActivityIndicator size="small" color="#0D0F11" />
                    ) : (
                      <Ionicons name="document-text-outline" size={16} color="#0D0F11" />
                    )}
                    <Text style={webDesktopStyles.primaryBtnWhiteText}>
                      {invoiceDownloading ? "Preparing…" : "Download Company Invoice Details"}
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* NOTIFICATIONS CARD — wraps NotificationPreferencesSection
                    (unchanged) in the new card chrome. The inner switches
                    stay disabled on web, same as today. */}
                <View style={webDesktopStyles.card} testID="profile-notifications-card-web">
                  <View style={webDesktopStyles.cardHead}>
                    <Ionicons name="notifications-outline" size={18} color="#F5F5F5" />
                    <Text style={webDesktopStyles.cardHeadText}>Notifications</Text>
                  </View>
                  <NotificationPreferencesSection colors={colors} />
                </View>

                <SecuritySection colors={colors} />
              </View>
            </View>

            {/* ───── Full-width footer ───── */}
            <TouchableOpacity
              testID="logout-button-web"
              style={webDesktopStyles.signOutCard}
              onPress={handleLogout}
            >
              <Ionicons name="log-out-outline" size={20} color="#F87171" />
              <Text style={webDesktopStyles.signOutText}>Sign Out</Text>
            </TouchableOpacity>

            <View style={webDesktopStyles.dangerCard}>
              <View style={{ flex: 1 }}>
                <Text style={webDesktopStyles.dangerEyebrow}>DANGER ZONE</Text>
                <Text style={webDesktopStyles.dangerBody}>
                  Your account is deactivated immediately. TradeAPP retains your dealership records for legal and auditing purposes. Contact <Text style={{ fontWeight: "700" }}>dave@fourbuy.co.za</Text> if you just need to update your details.
                </Text>
              </View>
              <TouchableOpacity
                testID="delete-account-button-web"
                style={webDesktopStyles.dangerBtn}
                onPress={() => setDeleteAccountOpen(true)}
              >
                <Ionicons name="trash-outline" size={14} color="#F5F5F5" />
                <Text style={webDesktopStyles.dangerBtnText}>Delete my account</Text>
              </TouchableOpacity>
            </View>
          </View>
  );
}
