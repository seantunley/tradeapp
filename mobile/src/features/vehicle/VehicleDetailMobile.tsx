import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { MobileOverlays } from "@/src/features/vehicle/mobile/MobileOverlays";
import { MobileDealAndActions } from "@/src/features/vehicle/mobile/MobileDealAndActions";
import { MobileAdminTools } from "@/src/features/vehicle/mobile/MobileAdminTools";
import { MobileMarketAndReports } from "@/src/features/vehicle/mobile/MobileMarketAndReports";
import { MobileConditionAndHistory } from "@/src/features/vehicle/mobile/MobileConditionAndHistory";
import { MobileOfferCard } from "@/src/features/vehicle/mobile/MobileOfferCard";
import { MobileHeroAndDetails } from "@/src/features/vehicle/mobile/MobileHeroAndDetails";
import { MobileHeader } from "@/src/features/vehicle/mobile/MobileHeader";

/** The admins' classic car page on a phone or narrow web (dealers get the Car Feed pages, #621, #622). */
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
