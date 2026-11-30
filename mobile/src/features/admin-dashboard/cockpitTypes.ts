

export type CoverOffer = {
    id: string;
    price_zar: number;
    note?: string | null;
    created_at: string;
    agent_name?: string | null;
    agent_phone?: string | null;
    agent_dealership_name?: string | null;
  };

export type MtdStats = {
    period: { start: string; end: string; month: string };
    evaluations: { priced_count: number; billable_count: number };
    reports: {
      count: number;
      amount_zar: number;
      by_type: { type: string; name: string; count: number; amount_zar: number }[];
    };
    covers: { count: number; total_zar: number };
    billing: {
      submission_amount_zar: number;
      report_amount_zar: number;
      cover_fee_amount_zar: number;
      cover_fee_count: number;
      advertising_amount_zar: number;
      advertising_count: number;
      total_zar: number;
      submission_fee_zar: number;
    };
  };

export type DealerOutcome = {
    dealership_id: string;
    name: string;
    pending: number;
    deal_done: number;
    no_deal: number;
    sold: number;
    gross_profit_zar: number;
    total: number;
  };
