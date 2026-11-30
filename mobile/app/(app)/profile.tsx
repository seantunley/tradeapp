import { useEffect, useMemo, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, Image, Share, Platform, useWindowDimensions, Modal, TextInput, ActivityIndicator, KeyboardAvoidingView, Alert, Pressable } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { apiFetch, TOKEN_KEY } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { SafeAreaView } from "react-native-safe-area-context";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { useAuth } from "@/src/context/AuthContext";
import { spacing, radius, fonts, BRAND } from "@/src/theme";
import { useThemeColors, useTheme, type Palette } from "@/src/theme/ThemeContext";
import BrandLogo from "@/src/components/BrandLogo";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { makeStyles, webDesktopStyles } from "@/src/features/profile/styles";
import { DeleteAccountModal } from "@/src/features/profile/DeleteAccountModal";

export default function Profile() {
  const colors = useThemeColors();
  const { width: winW } = useWindowDimensions();
  // Desktop web: the cover photo was designed as a phone-width banner
  // (aspect ratio ~2.3:1 at 160dp tall). At >900dp viewports it stretched
  // horrifically wide, so we cap the banner inside a padded, centered
  // rounded card at desktop widths.
  const isWide = Platform.OS === "web" && winW >= 900;
  // Desktop two-column refresh (Feb 2026): a brand-new layout that
  // splits dealer identity / share / theme on the left and company /
  // invoice / notifications on the right, with sign-out + danger zone
  // full-width below. Only kicks in on the dealer surface at
  // viewport ≥ 1024 px; native, narrow web and admin fall through to
  // the existing single-column render below (byte-identical).
  const isDesktopDealer =
    Platform.OS === "web" && winW >= 1024;
  const styles = useMemo(() => makeStyles(colors, isWide), [colors, isWide]);
  const { mode, toggle } = useTheme();
  const { user, logout } = useAuth();
  const router = useRouter();
  const tabBarHeight = useBottomTabBarHeight();
  const [sharing, setSharing] = useState(false);

  // ---------------------------------------------------------------------
  // Company Invoice Details — separate un-branded PDF the dealer can
  // hand to suppliers or customers. The dealership doc holds banking +
  // contact fields that the dealer can self-manage (backend endpoints:
  // GET/PATCH /api/my-dealership; PDF at
  // /api/my-dealership/invoice-details.pdf).
  // ---------------------------------------------------------------------
  type DealershipInvoiceFields = {
    id?: string;
    name?: string | null;
    address?: string | null;
    company_reg_no?: string | null;
    vat_no?: string | null;
    contact_person?: string | null;
    contact_email?: string | null;
    contact_phone?: string | null;
    website?: string | null;
    bank_name?: string | null;
    bank_account_holder?: string | null;
    bank_account_no?: string | null;
    bank_branch_code?: string | null;
    bank_account_type?: string | null;
    bank_swift?: string | null;
    invoice_notes?: string | null;
  };
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [dealership, setDealership] = useState<DealershipInvoiceFields | null>(null);
  const [invoiceForm, setInvoiceForm] = useState<DealershipInvoiceFields>({});
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceSaving, setInvoiceSaving] = useState(false);
  const [invoiceDownloading, setInvoiceDownloading] = useState(false);

  useEffect(() => {
    if (user?.role !== "dealer") return;
    // Lazy-load the dealership record once per profile mount so the
    // Company Invoice Details section can show pre-existing values.
    // Failures are non-fatal — the modal will show an empty form and
    // the download button will surface any auth error at click time.
    (async () => {
      try {
        setInvoiceLoading(true);
        const r = await apiFetch("/api/my-dealership");
        const d = r?.dealership || null;
        if (d) {
          setDealership(d);
          setInvoiceForm({
            address: d.address ?? "",
            contact_person: d.contact_person ?? "",
            contact_email: d.contact_email ?? "",
            contact_phone: d.contact_phone ?? "",
            website: d.website ?? "",
            bank_name: d.bank_name ?? "",
            bank_account_holder: d.bank_account_holder ?? "",
            bank_account_no: d.bank_account_no ?? "",
            bank_branch_code: d.bank_branch_code ?? "",
            bank_account_type: d.bank_account_type ?? "",
            bank_swift: d.bank_swift ?? "",
            invoice_notes: d.invoice_notes ?? "",
          });
        }
      } catch {
        /* non-fatal — keep the section usable */
      } finally {
        setInvoiceLoading(false);
      }
    })();
  }, [user?.role]);

  const saveInvoiceDetails = async () => {
    try {
      setInvoiceSaving(true);
      // Send blanks as null so the backend can clear a field the dealer
      // deliberately wiped. `exclude_none=True` on the pydantic model
      // means empty strings still hit the DB (blanking works), while
      // omitted keys keep the existing value untouched.
      const body = { ...invoiceForm };
      const r = await apiFetch("/api/my-dealership", {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setDealership(r?.dealership || null);
      setInvoiceOpen(false);
      Alert.alert("Saved", "Your company invoice details have been updated.");
    } catch (e: any) {
      Alert.alert("Could not save", e?.message || "Unknown error.");
    } finally {
      setInvoiceSaving(false);
    }
  };

  const downloadInvoicePdf = async () => {
    try {
      setInvoiceDownloading(true);
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
      const ts = Date.now();
      const filename = `${(dealership?.name || "company").replace(/\s+/g, "_")}_invoice_details.pdf`;
      if (Platform.OS === "web") {
        // Web: fetch with header, blob → open in new tab. Safer than
        // putting the token in the URL (would leak into browser history).
        const res = await fetch(`${base}/api/my-dealership/invoice-details.pdf?t=${ts}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: "no-store" as any,
        });
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        // Trigger a download rather than an in-tab open — this is a
        // supplier/customer artefact, so a File download is friendlier
        // than a preview tab.
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
      } else {
        // Native: download to cache, then share. The share sheet is the
        // right primitive here — dealer wants to attach the PDF to a
        // WhatsApp / email to the supplier.
        const path = `${FileSystem.cacheDirectory}${filename}`;
        const dl = await FileSystem.downloadAsync(
          `${base}/api/my-dealership/invoice-details.pdf?t=${ts}&access_token=${encodeURIComponent(token || "")}`,
          path,
        );
        if (dl.status !== 200) throw new Error(`Server returned ${dl.status}`);
        const canShare = await Sharing.isAvailableAsync();
        if (canShare) {
          await Sharing.shareAsync(dl.uri, {
            mimeType: "application/pdf",
            dialogTitle: "Company Invoice Details",
            UTI: "com.adobe.pdf",
          });
        } else {
          await WebBrowser.openBrowserAsync(dl.uri);
        }
      }
    } catch (e: any) {
      Alert.alert("Download failed", e?.message || "Could not generate the PDF.");
    } finally {
      setInvoiceDownloading(false);
    }
  };

  // Referral code is auto-generated for every dealer at account creation
  // (and lazily on /auth/me for accounts that pre-date the feature). It's
  // a lifetime code — the same one for the entire duration of the account.
  const referralCode: string | null = (user as any)?.referral_code ?? null;
  // Backend enriches /auth/me with `referred_by` for dealers that were
  // signed up via another dealer's referral link. Payload shape:
  //   { name: string, dealership?: string|null, code?: string|null }
  const referredBy = (user as any)?.referred_by as
    | { name: string; dealership?: string | null; code?: string | null }
    | null
    | undefined;

  const buildShareUrl = (code: string): string => {
    // In dev this comes from the packager proxy URL; in production it
    // is the deployed domain (set at build time).
    // We deliberately have NO hardcoded fallback here — falling back
    // to a specific preview URL would send referral links to the wrong
    // domain post-deploy, so if the env var is missing we return an
    // empty string and the Share sheet will surface the code alone.
    // The website, not the API: EXPO_PUBLIC_APP_URL when set (API and site may live on different hosts), else
    // this page's own origin on web, else the API host (same-origin deployments). Plain `process.env.X` so
    // Expo inlines it at build time (APP-13).
    const base =
      process.env.EXPO_PUBLIC_APP_URL ||
      (Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : "") ||
      process.env.EXPO_PUBLIC_BACKEND_URL;
    if (!base) return "";
    return `${base.replace(/\/$/, "")}/register?ref=${encodeURIComponent(code)}`;
  };

  const handleShare = async () => {
    if (!referralCode || sharing) return;
    setSharing(true);
    try {
      const url = buildShareUrl(referralCode);
      const message =
        `Join TradeAPP — the vehicle valuation app for dealers.\n\n` +
        `Use my referral code when you sign up:  ${referralCode}\n\n` +
        `${url}`;
      // React Native's cross-platform Share API — falls back to the OS
      // share sheet on native and copy-to-clipboard on web (Share is a
      // no-op there, so we also copy manually).
      if (Platform.OS === "web") {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const nav: any = (globalThis as any).navigator;
          if (nav?.share) {
            await nav.share({ title: "TradeAPP", text: message, url });
          } else if (nav?.clipboard?.writeText) {
            await nav.clipboard.writeText(message);
            // eslint-disable-next-line no-alert
            (globalThis as any).alert?.("Referral message copied to clipboard.");
          }
        } catch {
          /* user cancelled — no-op */
        }
      } else {
        await Share.share({ message, url, title: "TradeAPP" });
      }
    } finally {
      setSharing(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    router.replace("/(auth)/login");
  };

  if (!user) return null;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Profile</Text>
          <Text style={styles.brandTag}>{BRAND.name}</Text>
        </View>
        <BrandLogo size="sm" linkToHome />
      </View>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: tabBarHeight + spacing.md }]}>
        {isDesktopDealer && user.role === "dealer" ? (
          /* ───────────────────────────────────────────────────────
             Desktop dealer refresh (Feb 2026). Mounted ONLY when
             viewport ≥ 1024 px AND the user is a dealer. Native,
             narrow web and admin fall through to the existing
             single-column render below — byte-identical with the
             prior version so no regression surface. All state,
             handlers, data bindings and the shared InvoiceModal /
             DeleteAccountModal below are reused verbatim.
             ─────────────────────────────────────────────────────── */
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
                      Invite another dealer to TradeAPP. When they&apos;re onboarded and earn a TradeAPP Rewards point, you earn one too — for the lifetime of their account.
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
        ) : (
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
                <ActivityIndicator size="small" color={colors.onPrimary} />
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
              Your profile details, job title, photos and dealership branding are managed by TradeAPP. Please contact your TradeAPP administrator to request any changes.
            </Text>
          </View>
        ) : null}

        {/* Share TradeAPP — dealer-only referral code + native share sheet.
            Every referred dealer earns THEIR referrer a matching TradeAPP
            Reward point for every point they earn — indefinitely. */}
        {user.role === "dealer" && referralCode ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Share TradeAPP</Text>
            <Text style={styles.hintText}>
              Invite another dealer to TradeAPP. When they&apos;re onboarded and earn a TradeAPP Rewards point, you earn one too — for the lifetime of their account.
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
                accessibilityLabel="Share TradeAPP with a dealer"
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
                Your account is deactivated immediately. TradeAPP retains your dealership records for legal and auditing purposes. Contact <Text style={{ fontWeight: "700" }}>dave@fourbuy.co.za</Text> if you just need to update your details.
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
        )}
      </ScrollView>
      <DeleteAccountModal
        visible={deleteAccountOpen}
        onClose={() => setDeleteAccountOpen(false)}
        onDeleted={async () => {
          setDeleteAccountOpen(false);
          await logout();
          router.replace("/(auth)/login" as any);
        }}
        colors={colors}
      />
      {/* Company Invoice Details editor — modal so we don't blow up
          the profile scroll surface for the many dealers who won't
          need this every session. */}
      <Modal
        visible={invoiceOpen}
        transparent
        animationType={isDesktopDealer ? "fade" : "slide"}
        onRequestClose={() => setInvoiceOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={isDesktopDealer ? webDesktopStyles.invoiceModalBackdrop : styles.modalBackdrop}
        >
          {isDesktopDealer ? (
            /* Web-desktop invoice editor — centred ≤640 px card with
               2-column field groups. Shares `invoiceForm` state and
               the `saveInvoiceDetails` handler with the sheet below;
               no new fields, no new validation, no new side-effects. */
            <View style={webDesktopStyles.invoiceModalCard} testID="profile-invoice-modal-web">
              <View style={webDesktopStyles.invoiceModalHead}>
                <Ionicons name="document-text-outline" size={18} color="#F5F5F5" />
                <Text style={webDesktopStyles.invoiceModalTitle}>Company Invoice Details</Text>
                <TouchableOpacity
                  onPress={() => setInvoiceOpen(false)}
                  style={webDesktopStyles.invoiceModalCloseBtn}
                  testID="profile-invoice-close-web"
                 accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={22} color="#F5F5F5" />
                </TouchableOpacity>
              </View>
              <ScrollView
                contentContainerStyle={webDesktopStyles.invoiceModalBody}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={webDesktopStyles.cardBody}>
                  These details appear on the un-branded PDF you can send to suppliers and customers. Leave any field blank to hide it.
                </Text>

                {/* BUSINESS ADDRESS */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>BUSINESS ADDRESS</Text>
                  <View style={webDesktopStyles.invoiceFieldFull}>
                    <Text style={webDesktopStyles.invoiceFieldLabel}>Business address</Text>
                    <TextInput
                      style={[webDesktopStyles.invoiceInput, webDesktopStyles.invoiceTextarea]}
                      value={invoiceForm.address || ""}
                      onChangeText={(v) => setInvoiceForm({ ...invoiceForm, address: v })}
                      placeholder="Street address, suburb, city, postcode"
                      placeholderTextColor="#6B6E74"
                      multiline
                    />
                  </View>
                </View>

                {/* CONTACT */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>CONTACT</Text>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Contact person</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.contact_person || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_person: v })}
                        placeholder="e.g. John Smith"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Email</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.contact_email || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_email: v })}
                        placeholder="name@company.co.za"
                        autoCapitalize="none"
                        keyboardType="email-address"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Phone</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.contact_phone || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_phone: v })}
                        placeholder="+27 ..."
                        keyboardType="phone-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Website</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.website || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, website: v })}
                        placeholder="www.example.co.za"
                        autoCapitalize="none"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                </View>

                {/* BANKING */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>BANKING</Text>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Bank name</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_name || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_name: v })}
                        placeholder="e.g. FNB"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account holder</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_account_holder || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_holder: v })}
                        placeholder="Company (Pty) Ltd"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account number</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_account_no || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_no: v })}
                        placeholder="123456789"
                        keyboardType="number-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Branch / universal code</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_branch_code || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_branch_code: v })}
                        placeholder="250655"
                        keyboardType="number-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account type</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_account_type || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_type: v })}
                        placeholder="e.g. Business Cheque"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>SWIFT / BIC</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.bank_swift || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_swift: v })}
                        placeholder="e.g. FIRNZAJJ"
                        autoCapitalize="characters"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                </View>

                {/* NOTES */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>NOTES</Text>
                  <View style={webDesktopStyles.invoiceFieldFull}>
                    <Text style={webDesktopStyles.invoiceFieldLabel}>Invoice notes</Text>
                    <TextInput
                      style={[webDesktopStyles.invoiceInput, webDesktopStyles.invoiceTextarea, { minHeight: 90 }]}
                      value={invoiceForm.invoice_notes || ""}
                      onChangeText={(v) => setInvoiceForm({ ...invoiceForm, invoice_notes: v })}
                      placeholder="e.g. Payment terms: 30 days. Quote invoice number as reference."
                      placeholderTextColor="#6B6E74"
                      multiline
                    />
                  </View>
                </View>
              </ScrollView>
              <View style={webDesktopStyles.invoiceModalFoot}>
                <TouchableOpacity
                  style={[webDesktopStyles.primaryBtnWhite, invoiceSaving && { opacity: 0.6 }]}
                  onPress={saveInvoiceDetails}
                  disabled={invoiceSaving}
                  testID="profile-invoice-save-web"
                >
                  {invoiceSaving ? (
                    <ActivityIndicator size="small" color="#0D0F11" />
                  ) : (
                    <Text style={webDesktopStyles.primaryBtnWhiteText}>Save</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          ) : (
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Company Invoice Details</Text>
              <TouchableOpacity
                onPress={() => setInvoiceOpen(false)}
                style={styles.modalClose}
                testID="profile-invoice-close"
               accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
            <ScrollView
              contentContainerStyle={{ paddingBottom: 24 }}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.modalHelper}>
                These details appear on the un-branded PDF you can send to
                suppliers and customers. Leave any field blank to hide it.
              </Text>

              <Text style={styles.modalGroupTitle}>Business address</Text>
              <TextInput
                style={[styles.modalInput, { minHeight: 68 }]}
                value={invoiceForm.address || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, address: v })}
                placeholder="Street address, suburb, city, postcode"
                placeholderTextColor={colors.textSecondary}
                multiline
              />

              <Text style={styles.modalGroupTitle}>Contact</Text>
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.contact_person || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_person: v })}
                placeholder="Contact person (e.g. John Smith)"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.contact_email || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_email: v })}
                placeholder="Email"
                autoCapitalize="none"
                keyboardType="email-address"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.contact_phone || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_phone: v })}
                placeholder="Phone"
                keyboardType="phone-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.website || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, website: v })}
                placeholder="Website (e.g. www.example.co.za)"
                autoCapitalize="none"
                placeholderTextColor={colors.textSecondary}
              />

              <Text style={styles.modalGroupTitle}>Banking</Text>
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_name || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_name: v })}
                placeholder="Bank name"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_account_holder || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_holder: v })}
                placeholder="Account holder"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_account_no || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_no: v })}
                placeholder="Account number"
                keyboardType="number-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_branch_code || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_branch_code: v })}
                placeholder="Branch / universal code"
                keyboardType="number-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_account_type || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_type: v })}
                placeholder="Account type (e.g. Business Cheque)"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.bank_swift || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_swift: v })}
                placeholder="SWIFT / BIC (for international)"
                autoCapitalize="characters"
                placeholderTextColor={colors.textSecondary}
              />

              <Text style={styles.modalGroupTitle}>Notes</Text>
              <TextInput
                style={[styles.modalInput, { minHeight: 90 }]}
                value={invoiceForm.invoice_notes || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, invoice_notes: v })}
                placeholder="e.g. Payment terms: 30 days. Quote invoice number as reference."
                placeholderTextColor={colors.textSecondary}
                multiline
              />

              <TouchableOpacity
                style={[styles.modalPrimaryBtn, invoiceSaving && { opacity: 0.6 }]}
                onPress={saveInvoiceDetails}
                disabled={invoiceSaving}
                testID="profile-invoice-save"
              >
                {invoiceSaving ? (
                  <ActivityIndicator size="small" color={colors.onPrimary} />
                ) : (
                  <Text style={styles.modalPrimaryBtnText}>Save</Text>
                )}
              </TouchableOpacity>
            </ScrollView>
          </View>
          )}
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

