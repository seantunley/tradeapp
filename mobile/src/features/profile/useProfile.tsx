import { useEffect, useMemo, useState } from "react";
import { Share, Platform, useWindowDimensions } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { apiFetch, withSession, grantedUrl } from "@/src/api";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { useAuth } from "@/src/context/AuthContext";
import { useThemeColors, useTheme } from "@/src/theme/ThemeContext";
import { useRouter } from "expo-router";
import { makeStyles } from "@/src/features/profile/styles";

export type DealershipInvoiceFields = {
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

/** State, data loading and handlers of the Profile screen, returned as one view model. `details: false` skips loading the
 *  company invoice details (the redesigned Profile loads them per acting dealership, redesign/profile/useDetails). */
export function useProfile({ details = true }: { details?: boolean } = {}) {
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
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [dealership, setDealership] = useState<DealershipInvoiceFields | null>(null);
  const [invoiceForm, setInvoiceForm] = useState<DealershipInvoiceFields>({});
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceSaving, setInvoiceSaving] = useState(false);
  const [invoiceDownloading, setInvoiceDownloading] = useState(false);
  useEffect(() => {
    if (!details || user?.role !== "dealer") return; // the redesign loads them itself, per acting dealership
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
      } catch { /* silent-ok: apiFetch reports a failed request; the form opens empty and the download shows any refusal */ } finally {
        setInvoiceLoading(false);
      }
    })();
  }, [user?.role, details]);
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
      toast.success("Saved", "Your company invoice details have been updated.");
    } catch (e: any) {
      toast.error("Couldn't save the invoice details", e);
    } finally {
      setInvoiceSaving(false);
    }
  };
  const downloadInvoicePdf = async () => {
    try {
      setInvoiceDownloading(true);
      const session = await withSession();
      const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
      const ts = Date.now();
      const filename = `${(dealership?.name || "company").replace(/\s+/g, "_")}_invoice_details.pdf`;
      if (Platform.OS === "web") {
        // Web: fetch with header, blob → open in new tab. Safer than
        // putting the token in the URL (would leak into browser history).
        const res = await fetch(`${base}/api/my-dealership/invoice-details.pdf?t=${ts}`, {
          ...session,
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
          await grantedUrl("/api/my-dealership/invoice-details.pdf", `t=${ts}`),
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
      toast.error("Couldn't download the invoice details PDF", e);
    } finally {
      setInvoiceDownloading(false);
    }
  };
  // Referral code is auto-generated for every dealer at account creation
  // (and lazily on /auth/me for accounts that pre-date the feature). It's
  // a lifetime code — the same one for the entire duration of the account.
  const referralCode: string | null = user?.referral_code ?? null;
  // Backend enriches /auth/me with `referred_by` for dealers that were
  // signed up via another dealer's referral link. Payload shape:
  //   { name: string, dealership?: string|null, code?: string|null }
  const referredBy = user?.referred_by as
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
        `Join TradeApp — the vehicle valuation app for dealers.\n\n` +
        `Use my referral code when you sign up:  ${referralCode}\n\n` +
        `${url}`;
      // React Native's cross-platform Share API — falls back to the OS
      // share sheet on native and copy-to-clipboard on web (Share is a
      // no-op there, so we also copy manually).
      if (Platform.OS === "web") {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const nav: any = globalThis.navigator;
          if (nav?.share) {
            await nav.share({ title: "TradeApp", text: message, url });
          } else if (nav?.clipboard?.writeText) {
            await nav.clipboard.writeText(message);
            toast.success("Copied", "Referral message copied to the clipboard.");
          }
        } catch { /* silent-ok: the person closed the share sheet */ }
      } else {
        await Share.share({ message, url, title: "TradeApp" });
      }
    } finally {
      setSharing(false);
    }
  };
  const handleLogout = async () => {
    await logout();
    router.replace("/(auth)/login");
  };

  return {
    colors,
    winW,
    isWide,
    isDesktopDealer,
    styles,
    mode,
    toggle,
    user,
    logout,
    router,
    tabBarHeight,
    sharing,
    setSharing,
    invoiceOpen,
    setInvoiceOpen,
    deleteAccountOpen,
    setDeleteAccountOpen,
    dealership,
    setDealership,
    invoiceForm,
    setInvoiceForm,
    invoiceLoading,
    setInvoiceLoading,
    invoiceSaving,
    setInvoiceSaving,
    invoiceDownloading,
    setInvoiceDownloading,
    saveInvoiceDetails,
    downloadInvoicePdf,
    referralCode,
    referredBy,
    buildShareUrl,
    handleShare,
    handleLogout,
  };
}

export type ProfileVM = ReturnType<typeof useProfile>;
