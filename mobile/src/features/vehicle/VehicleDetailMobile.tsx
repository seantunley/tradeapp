import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Image, Platform, Alert } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { spacing } from "@/src/theme";
import type { DealInfo } from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { CoverOfferTermsButton } from "@/src/components/CoverOfferTerms";
import DetailRow from "@/src/components/vehicle/DetailRow";
import EditResubmitCard from "@/src/components/vehicle/EditResubmitCard";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import IdentityLicenseSection from "@/src/components/vehicle/IdentityLicenseSection";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import CoverOffersReceivedCard from "@/src/components/vehicle/CoverOffersReceivedCard";
import DealerOfferCard from "@/src/components/vehicle/DealerOfferCard";
import CoverPlacementBar from "@/src/components/vehicle/CoverPlacementBar";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import AssignSuppliersModal from "@/src/components/vehicle/modals/AssignSuppliersModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";
import { PriceModal, DeclineModal } from "@/src/components/vehicle/modals/PriceDeclineModals";
import { apiFetch } from "@/src/api";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import BrandLogo from "@/src/components/BrandLogo";
import CheckLiveListingsCard from "@/src/components/vehicle/CheckLiveListingsCard";
import LiveListingsModal from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR, computeServiceGap, formatMonthsAgo, formatKm } from "@/src/utils/format";
import { resolvePhoto, confirmAsync } from "@/src/utils/vehicle-detail";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { MobileOverlays } from "@/src/features/vehicle/mobile/MobileOverlays";
import { MobileDealAndActions } from "@/src/features/vehicle/mobile/MobileDealAndActions";
import { MobileAdminTools } from "@/src/features/vehicle/mobile/MobileAdminTools";
import { MobileMarketAndReports } from "@/src/features/vehicle/mobile/MobileMarketAndReports";
import { MobileConditionAndHistory } from "@/src/features/vehicle/mobile/MobileConditionAndHistory";
import { MobileOfferCard } from "@/src/features/vehicle/mobile/MobileOfferCard";
import { MobileHeroAndDetails } from "@/src/features/vehicle/mobile/MobileHeroAndDetails";
import { MobileHeader } from "@/src/features/vehicle/mobile/MobileHeader";

/** Phone and narrow layout. */
export function VehicleDetailMobile({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    isCoverMode,
    scrollRef,
    _isWideWeb,
  } = view;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <MobileHeader view={view} />

      <KeyboardAwareScrollView
        ref={scrollRef as any}
        contentContainerStyle={[
          styles.scroll,
          _isWideWeb && { maxWidth: 1600 },
          isCoverMode && { paddingBottom: 220 },
        ]}
        keyboardShouldPersistTaps="handled"
        // Keep the focused TextInput 24px above the keyboard so the
        // "My Offer" amount is visible while the dealer is typing.
        bottomOffset={24}
      >
        <MobileHeroAndDetails view={view} />
        <MobileOfferCard view={view} />

        <MobileConditionAndHistory view={view} />

        {/* AI Market Analysis — collapsed by default. See MarketAnalysisCard. */}
        <MobileMarketAndReports view={view} />

        <MobileAdminTools view={view} />

        {/* ==================== DEALER OFFER CARD ====================
            Moved to the top of the ordered block (Feb 2027 reorder) —
            see the `My Offer → Market Values → VIN-Linked Report →
            Advertising Blurb → Deal` block above. */}

        <MobileDealAndActions view={view} />

      </KeyboardAwareScrollView>

      <MobileOverlays view={view} />
    </SafeAreaView>
  );
}
