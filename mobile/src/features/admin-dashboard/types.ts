

export type ReconItem = {
  label: string;
  category?: string | null;
  amount_zar: number;
  photo?: string | null;
  photos?: string[];
};

export type Submission = {
  id: string;
  reference?: string;
  dealer_name?: string;
  submitted_by_name?: string | null;
  submitted_by_job_title?: string | null;
  submitted_at?: string | null;
  dealership_id?: string | null;
  company_name?: string;
  make_name: string;
  model_name: string;
  derivative_name: string;
  year: number;
  mileage: number;
  colour: string;
  condition: number;
  status: "pending" | "priced" | "declined";
  bucket?: "incoming" | "priced" | "archived";
  /** The queue's state and attention flag, worked out by the server (#1126; routes/admin_submissions.queue_state). */
  state?: Exclude<QueueState, "attention"> | null;
  attention?: boolean;
  dealership_name?: string | null;
  submitter_name?: string | null;
  outcome?: { done?: boolean | null; buyer_kind?: "cover" | "outside" | "stock" | null; no_deal_reason?: string | null } | null;
  feed_until?: string | null;
  cover_count?: number;
  top_cover_zar?: number | null;
  highest_cover_zar?: number | null;
  tu_values_trade?: number | null;
  /** The trade value that stands now: null when a newer answer without a price superseded the stored one (#1126). */
  tu_trade_current?: number | null;
  license_number?: string | null;
  vin?: string;
  price: number | null;
  price_source?: string | null; // "transunion" for a car valued at submit (#331)
  priced_at?: string | null;
  created_at: string;
  factory_warranty?: boolean;
  factory_warranty_status?: "active" | "expired" | null;
  maintenance_plan_status?: "active" | "expired" | null;
  accident_damage?: boolean;
  front_photo?: string | null;
  unseen?: boolean;
  // M&M catalogue code — stored at submit time; TU fallback.
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
};

export type SubmissionFull = Submission & {
  /** The car's ownership report as the admin detail returns it (#468); `has_original_pdf` from the server (#469). */
  reports?: {
    kredo_cartrust?: {
      status?: string; ordered_at?: string | null; completed_at?: string | null; has_original_pdf?: boolean; has_certificate?: boolean;
    } | null;
  } | null;
  submitter_profile_pic?: string | null;
  submitter_cover_photo?: string | null;
  photos?: Record<string, string>;
  dealer_email?: string;
  dealer_phone?: string;
  dealer_first_name?: string;
  license_disk_data?: string;
  price_notes?: string | null;
  fuel_type?: string;
  year_of_production?: number;
  transmission?: string;
  year_registered?: number;
  variant_manufacture_range?: { min?: number; max?: number } | null;
  // Legacy fields
  exterior_condition?: number;
  tyre_condition?: number;
  // Four condition pillars
  mechanical_condition?: number;
  cosmetic_condition?: number;
  interior_condition?: number;
  history_condition?: number;
  windscreen_condition?: string;
  service_history?: string;
  service_record?: import("@/src/features/submit/submitTypes").ServiceRecord | null;
  last_service_date?: string;
  last_service_mileage?: number | null;
  paint_evidence?: boolean;
  paint_quality?: string | null;
  accident_damage_types?: string[];
  reconditioning_items?: ReconItem[];
  reconditioning_total_zar?: number;
  vin?: string;
  engine_number?: string;
  rim_size?: number | null;
  market_analysis?: {
    analysis?: {
      estimated_market_range_zar?: { low: number; high: number; typical: number };
      trade_price_estimate_zar?: number;
      retail_price_estimate_zar?: number;
      listings_summary?: string;
      key_factors?: string[];
      confidence?: string;
      disclaimer?: string;
    };
    /** Made by an older method (#122): no analysis is sent, only this. */
    outdated?: boolean;
    /** Over 30 days old: marked by the server (routes/submission_ai.mark_aged), never worked out on screen. */
    aged?: boolean;
    /** Whole days since it was made, with `aged`; null when its date can't be read. */
    age_days?: number | null;
    generated_at?: string;
  } | null;
  tyre_estimate?: {
    estimate: {
      tyre_spec?: string;
      per_tyre_range_zar?: { low: number; high: number; typical: number };
      set_of_four_zar?: { low: number; high: number; typical: number };
      fitment_and_balance_zar?: number;
      total_replacement_estimate_zar?: number;
      recommended_brands?: string[];
      notes?: string;
      confidence?: string;
      disclaimer?: string;
      raw?: string;
    };
    generated_at: string;
  } | null;

  // Kredo cached vehicle-values snapshot (locked at valuation).
  market_values?: {
    status?: "ok" | "loading" | "error";
    new_list_price_zar?: number | null;
    retail_price_zar?: number | null;
    trade_price_zar?: number | null;
    mm_code?: string | null;
    fetched_at?: string | null;
    error?: string | null;
  } | null;

  // Bimmervin cached factory-order snapshot (BMW/MINI/Rolls/ALPINA only).
  bimmer_spec?: {
    status?: "ok" | "error";
    vin?: string;
    series?: string | null;
    type_key?: string | null;
    colour_code?: string | null;
    fabric_code?: string | null;
    build_date?: string | null;
    options?: { code: string; kind: string; description?: string | null }[];
    captured_at?: string | null;
    error?: string | null;
  } | null;

  // Ordered VIN-linked reports (Lightstone / CarVertical / CarTrust).
  report_orders?: {
    id: string;
    type: string;
    name?: string;
    status?: string;
    ordered_at?: string;
    completed_at?: string | null;
    cost_zar?: number | null;
    pdf_url?: string | null;
  }[];

  // Cached Kredo VIN history (accident / claim history).
  kredo_vin_history?: {
    status?: "ok" | "error" | "loading";
    fetched_at?: string | null;
    data?: any;
    error?: string | null;
  } | null;

  // Full offer history — every price change with timestamp + notes.
  // Field names match the backend `price_history[]` schema.
  price_history?: {
    id?: string;
    action?: "offer" | "update";
    previous_price?: number | null;
    new_price: number;
    previous_notes?: string | null;
    new_notes?: string | null;
    comment?: string | null;
    admin_id?: string | null;
    admin_name?: string | null;
    at?: string;
  }[];
  // Dealer-private deal tracking. Admin sees this READ-ONLY. Pricing
  // agents never see it (backend strips it upstream).
  // The outcome (#211): done + buyer + agreed price, or no_deal_reason; My Offer is dealer_offer_zar. Buy-in and
  // profit are retired (#819, #833).
  deal?: {
    done?: boolean | null;
    sold?: boolean | null;
    buyer?: { kind?: "cover" | "outside" | "stock"; cover_id?: string | null } | null;
    sale_price_zar?: number | null;
    no_deal_reason?: string | null;
    dealer_offer_zar?: number | null;
    dealer_offer_at?: string | null;
    dealer_offer_history?: { price_zar: number; at?: string; by_name?: string }[];
    updated_at?: string | null;
    updated_by_name?: string | null;
  } | null;
};

/** The admin queue's tabs (#1126): a car's real state, plus "attention", which overlaps live and no outcome. */
export type QueueState = "live" | "no_outcome" | "done" | "nodeal" | "archived" | "attention";
export type QueueCounts = Record<QueueState, number>;
/** Why cars need attention, for the Overview: no current TransUnion value, and "Check valuation" (declined). */
export type AttentionReasons = { no_value: number; check: number };

export type CockpitView = "home" | "submissions" | "recon-review" | "dealers" | "rating" | "rewards" | "ads" | "catalogue" | "partner-api" | "ai" | "ava" | "billing" | "notifications" | "secrets";
