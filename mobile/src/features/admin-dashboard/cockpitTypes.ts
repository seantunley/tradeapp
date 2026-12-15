

export type CoverOffer = {
    id: string;
    price_zar: number;
    note?: string | null;
    created_at: string;
    agent_name?: string | null;
    agent_phone?: string | null;
    agent_dealership_name?: string | null;
    /** active, accepted, closed, declined (by the owner), cancelled; none on the oldest covers. */
    status?: string | null;
    last_price_change?: { previous?: number | null; amount?: number | null; at?: string | null } | null;
    history?: { price_zar?: number | null; at?: string | null }[];
  };

export type MtdStats = {
    period: { start: string; end: string; month: string };
    evaluations: { priced_count: number };
    reports: {
      count: number;
      by_type: { type: string; name: string; count: number }[];
    };
    covers: { count: number; total_zar: number };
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
