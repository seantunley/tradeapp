export type Dealer = {
  id: string;
  email: string;
  active?: boolean;
  is_pricing_agent?: boolean;
  is_manager?: boolean;
  is_cover_agent?: boolean;
  archived_at?: string | null;
  dealer_info: { first_name: string; last_name: string; phone: string; job_title?: string | null };
  company_info: { company_name: string; company_address: string };
  submission_count: number;
  reward_balance?: number;
  reward_lifetime_earned?: number;
  profile_pic?: string | null;
  cover_photo?: string | null;
  /** The list has the pictures' presence only (#585: they are in the photo store). */
  has_photos?: boolean;
  created_at: string;
  dealership_id?: string | null;
  dealership?: {
    id: string;
    name: string;
    address?: string;
    active?: boolean;
  } | null;
  // Populated by /api/admin/dealers when this dealer was created via
  // another dealer's referral link. Small subset only — never email/phone.
  referred_by?: {
    name: string;
    dealership?: string | null;
    code?: string | null;
  } | null;
};
