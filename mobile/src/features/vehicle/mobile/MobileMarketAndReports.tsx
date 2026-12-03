import type { DealInfo } from "@/src/types/vehicle";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import CoverOffersReceivedCard from "@/src/components/vehicle/CoverOffersReceivedCard";
import DealerOfferCard from "@/src/components/vehicle/DealerOfferCard";
import CheckLiveListingsCard from "@/src/components/vehicle/CheckLiveListingsCard";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";

/** Market analysis, live listings, covers received, market values and VIN reports (phone). */
/** `part`: only the market cards (analysis, AI, listings, TransUnion) or only VIN reports; unset renders it all. */
export function MobileMarketAndReports({ view, part }: { view: VehicleDetailView; part?: "market" | "reports" }) {
  const {
    styles,
    isCoverMode,
    router,
    colors,
    sub,
    isAdmin,
    isOpen,
    toggleSection,
    analysing,
    handleMarketAnalysis,
    isOwningDealer,
    estimatingTyres,
    handleTyreEstimate,
    tyreCollapsed,
    setTyreCollapsed,
    loadingInsights,
    handleFetchInsights,
    insightsCollapsed,
    setInsightsCollapsed,
    setLiveListingsBrand,
    setLiveListingsOpen,
    user,
    dealOfferInput,
    setDealOfferInput,
    dealSaving,
    patchDeal,
    parseMoneyInput,
    fmtZar,
    dealerOfferHistoryOpen,
    setDealerOfferHistoryOpen,
    coverOffers,
    coverOffersOpen,
    setCoverOffersOpen,
    refreshMarketValues,
    marketValues,
    marketValuesLoading,
    isBimmerSupported,
    isMbSupported,
    isOutvinSupported,
    outvinReportLabel,
    isLandroverSupported,
    isPorscheSupported,
    isFerrariSupported,
    REPORT_CATALOG,
    orderedReportTypes,
    orderingReportType,
    cartrust,
    cartrustLoading,
    setViewingReport,
    canOrderReports,
    showNoManagerAlert,
    setConfirmReport,
    openCartrust,
  } = view;
  return (
    <>
      {part !== "reports" ? (<>
      <MarketAnalysisCard
          analysis={sub.market_analysis}
          open={isOpen("ai")}
          onToggle={() => toggleSection("ai")}
          analysing={analysing}
          onAnalyse={handleMarketAnalysis}
          colors={colors}
          styles={styles}
        />

        {/* Compare Live Listings — Feb 2027 Change 13 superseded the
            inline collapsible section with the compact
            CheckLiveListingsCard tile row below, in the ordered block
            right above My Offer. The two inline brand cards
            (ComparableListingsCard + WeBuyCarsListingsCard) now live
            inside LiveListingsModal and are triggered from that card. */}

        {/* Tyre Replacement Estimate + Vehicle Insights.
            Aug 2026: opened to owning dealers too (previously admin-only).
            Cover-mode dealers see them; other dealers viewing a
            broadcast (pricing-agent workspace) don't. */}
        {(isAdmin || isOwningDealer) && !isCoverMode ? (
          <>
            <TyreEstimateCard
              tyreEstimate={sub.tyre_estimate}
              estimating={estimatingTyres}
              onEstimate={handleTyreEstimate}
              colors={colors}
              styles={styles}
              collapsed={tyreCollapsed}
              onToggleCollapsed={() => setTyreCollapsed(v => !v)}
            />
            <VehicleInsightsCard
              insights={(sub as any).vehicle_insights}
              loading={loadingInsights}
              onFetch={handleFetchInsights}
              colors={colors}
              styles={styles}
              collapsed={insightsCollapsed}
              onToggleCollapsed={() => setInsightsCollapsed(v => !v)}
            />
          </>
        ) : null}

        {/* ============================================================
            Feb 2027 reorder: the following five sections are rendered
            as a single ordered block so dealers hit "My Offer" first
            (the primary action) and never have to scroll past
            analysis cards to record their price. Order is spec'd:
              1) My Offer         — enlarged, high-contrast card
              2) Market Values    — Kredo trade / retail / new-list
              3) VIN-Linked Rep.  — on-demand vendor reports
              4) Advertising Blurb — gated behind Deal Done
              5) Deal Outcome     — two-button toggle (Deal Done / No Deal)
            `effectiveDealDone` combines the server-persisted
            `sub.deal.done` with the optimistic override set by the
            Deal toggle so the Advertising Blurb lock reacts in the
            same frame as the toggle tap. =========================== */}
        {(() => { return null; })()}

        {/* ---------- 0. Check Live Listings (Feb 2027 Change 13) ----------
            Compact tile row with two brand buttons (AutoTrader +
            WeBuyCars) that open the LiveListingsModal. Replaces the
            old inline "Compare Live Listings" collapsible section
            which was retired alongside this change. */}
        <CheckLiveListingsCard
          onOpen={(b) => {
            setLiveListingsBrand(b);
            setLiveListingsOpen(true);
          }}
          colors={colors}
        />
      </>) : null}

        {!part ? (<>
        {/* ---------- 1. My Offer ---------- */}
        {!isCoverMode && (isAdmin || isOwningDealer) ? (
          (() => {
            const deal = sub.deal as DealInfo | null | undefined;
            const canEditOffer =
              !isAdmin && isOwningDealer && !!(user?.is_manager ?? user?.is_pricing_agent);
            return (
              <DealerOfferCard
                deal={deal}
                isAdmin={isAdmin}
                canEditOffer={canEditOffer}
                dealOfferInput={dealOfferInput}
                onOfferInputChange={setDealOfferInput}
                dealSaving={dealSaving}
                onSaveOffer={(parsed) => patchDeal({ dealer_offer_zar: parsed })}
                parseMoneyInput={parseMoneyInput}
                formatMoneyString={formatMoneyString}
                fmtZar={fmtZar}
                dealerOfferHistoryOpen={dealerOfferHistoryOpen}
                onToggleHistory={() => setDealerOfferHistoryOpen((v) => !v)}
                colors={colors}
                styles={styles}
              />
            );
          })()
        ) : null}

        {/* ---------- 1b. Trade Covers (new Feb 2027) ----------
            Read-only list of binding cover offers placed on this
            submission by other dealers. Rendered directly under My
            Offer so the dealer sees competing numbers right next to
            their own. Only shown when at least one cover exists —
            the component itself returns null when the list is empty
            or when the viewer is in cover-placement mode. */}
        <CoverOffersReceivedCard
          sub={sub}
          coverOffers={coverOffers}
          isCoverMode={isCoverMode}
          open={coverOffersOpen}
          onToggle={() => setCoverOffersOpen((v) => !v)}
          colors={colors}
          styles={styles}
        />
        </>) : null}

        {part !== "reports" ? (<>
        {/* ---------- 2. Market Values ----------
            Kredo Vehicle Values — TU 4-row unified card (Feb 2026).
            Native path reads from `sub.market_values` (via the lock-
            after-first-ok endpoint `/api/submissions/{id}/market-values/
            refresh`) and hands it to the shared TuValuesCard component.
            The component applies the unified lock rule
            (`state === "ok" && vin && plate`) and renders the Refresh /
            lock-pill / status-note slots. Backend endpoint untouched. */}
        <TuValuesCard
          testIdPrefix="market-values"
          vin={sub?.vin}
          licenseNumber={sub?.license_number}
          onRefresh={refreshMarketValues}
          state={
            marketValues?.status === "ok"
              ? "ok"
              : marketValues?.status === "error"
              ? "error"
              : marketValuesLoading
              ? "loading"
              : marketValues
              ? "loading"
              : "idle"
          }
          error={marketValues?.error}
          snapshot={{
            mmCode: marketValues?.mm_code ?? null,
            newListPriceZar:
              typeof marketValues?.new_list_price_zar === "number"
                ? marketValues.new_list_price_zar
                : null,
            tradeZar:
              typeof marketValues?.trade_price_zar === "number"
                ? marketValues.trade_price_zar
                : null,
            retailZar:
              typeof marketValues?.retail_price_zar === "number"
                ? marketValues.retail_price_zar
                : null,
            fetchedAt: marketValues?.fetched_at ?? null,
          }}
        />
        </>) : null}

        {part !== "market" ? (<>
        {/* ---------- 3. VIN-Linked Reports ---------- */}
        <VinLinkedReportsCard
          sub={sub}
          isAdmin={isAdmin}
          isCoverMode={isCoverMode}
          isBimmerSupported={isBimmerSupported}
          isMbSupported={isMbSupported}
          isOutvinSupported={isOutvinSupported}
          outvinReportLabel={outvinReportLabel}
          isLandroverSupported={isLandroverSupported}
          isPorscheSupported={isPorscheSupported}
          isFerrariSupported={isFerrariSupported}
          reportCatalog={REPORT_CATALOG}
          orderedReportTypes={orderedReportTypes}
          orderingReportType={orderingReportType}
          cartrust={cartrust}
          cartrustLoading={cartrustLoading}
          open={isOpen("reports")}
          onToggle={() => toggleSection("reports")}
          onViewReport={(order) => setViewingReport(order)}
          onConfirmOrder={(choice) => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            setConfirmReport(choice as any);
          }}
          onOpenCartrust={() => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            openCartrust();
          }}
          canOrderReports={canOrderReports}
          onScanLicenseDisk={() => router.push({
            pathname: "/(app)/scan",
            params: { returnPath: "attachDisk", submissionId: sub.id },
          } as any)}
          colors={colors}
          styles={styles}
        />
        </>) : null}
    </>
  );
}
