// 評價（C-12）、回報問題（C-13、M-11）、出車補償（A-02）的資料存取（016）
import { invoke } from './dispatch';
import { supabase } from './supabase';

export const REVIEW_TEXT_MAX = 200;
export const REVIEW_PHOTO_MAX = 3;
export const REPORT_TEXT_MAX = 500;
export const REPORT_PHOTO_MAX = 6;

// 標籤順序：前 5 個是好的、後 5 個是壞的（資料庫 review_tags() 回傳的順序）
export const GOOD_TAG_COUNT = 5;

export interface MyReview {
  stars: number;
  tags: string[];
  text: string | null;
  photo_paths: string[];
  private_feedback: string | null;
  created_at: string;
}

export interface FeedbackState {
  review: 'open' | 'done' | 'expired' | null; // null：不能評價（還沒完工、不是案主）
  review_until: string | null;
  estimate_only: boolean;
  tags: string[];
  my_review: MyReview | null;
  dispute: { role: 'customer' | 'master'; kind: 'completed' | 'cancelled'; until: string } | null;
  dispute_types: { code: string; label: string }[];
  my_disputes: { created_at: string; type: string; status: string }[];
}

export async function feedbackState( orderId: string ): Promise<FeedbackState | null> {
  const { data, error } = await supabase.rpc( 'order_feedback_state', { p_order_id: orderId });
  if ( error ) {
    throw new Error( error.message );
  }
  return ( data ?? null ) as FeedbackState | null;
}

export type ReviewOutcome = 'submitted' | 'already' | 'expired' | 'not_completed' | 'not_allowed';

export async function submitReview( orderId: string, r: {
  stars: number; tags: string[]; text: string; photoPaths: string[]; privateFeedback: string;
}): Promise<ReviewOutcome> {
  const { data, error } = await supabase.rpc( 'review_submit', {
    p_order_id: orderId, p_stars: r.stars, p_tags: r.tags, p_text: r.text,
    p_photo_paths: r.photoPaths, p_private: r.privateFeedback,
  });
  if ( error ) {
    throw new Error( error.message );
  }
  return ( data as { outcome: ReviewOutcome }).outcome;
}

export const REVIEW_OUTCOME_TEXT: Record<Exclude<ReviewOutcome, 'submitted'>, string> = {
  already: '這筆預約已經評價過了。',
  expired: '已超過評價期限。',
  not_completed: '完工後才能評價。',
  not_allowed: '這筆預約不能評價。',
};

// 回報問題：經 dispatch 送出，才能推播管理者
export const reportIssue = ( orderId: string, type: string, description: string, mediaPaths: string[]) =>
  invoke<{ outcome: 'created' | 'not_allowed' }>({
    action: 'report', order_id: orderId, type, description, media_paths: mediaPaths,
  });

// ---------------------------------------------------------------------
// 出車補償
// ---------------------------------------------------------------------
export interface MyComp {
  last_month: string;
  last_amount: number;
  last_payout_date: string;
  last_paid_at: string | null;
  this_month: string;
  this_amount: number;
  this_payout_date: string;
  has_account: boolean;
}

export async function myCompSummary(): Promise<MyComp> {
  const { data, error } = await supabase.rpc( 'my_comp_summary' );
  if ( error ) {
    throw new Error( error.message );
  }
  return data as MyComp;
}

export interface PayoutAccount {
  bank_code: string;
  account_no: string;
  account_name: string;
}

export async function myPayoutAccount( masterId: string ): Promise<PayoutAccount | null> {
  const { data, error } = await supabase.from( 'master_payout_accounts' )
    .select( 'bank_code, account_no, account_name' ).eq( 'master_id', masterId ).maybeSingle();
  if ( error ) {
    throw new Error( error.message );
  }
  return data as PayoutAccount | null;
}

export async function savePayoutAccount( masterId: string, a: PayoutAccount ) {
  const { error } = await supabase.from( 'master_payout_accounts' )
    .upsert({ master_id: masterId, ...a }, { onConflict: 'master_id' });
  if ( error ) {
    throw new Error( error.code === '23514' ? '格式不正確，請檢查銀行代碼與帳號' : error.message );
  }
}

// 跟資料庫 master_payout_accounts 的檢查一致
export function payoutErrors( a: PayoutAccount ): string[] {
  const e: string[] = [];
  if ( !/^\d{3}$/.test( a.bank_code )) {
    e.push( '銀行代碼是 3 碼數字（例：812）' );
  }
  if ( !/^\d{10,16}$/.test( a.account_no )) {
    e.push( '帳號是 10～16 碼數字，不用加「-」' );
  }
  if ( !a.account_name.trim()) {
    e.push( '請填戶名' );
  }
  return e;
}

export interface CompOrder {
  order_id: string;
  cancelled_at: string;
  cancel_type: string;
  amount: number;
  fee_disputed: boolean;
}

export interface CompMaster {
  master_id: string;
  name: string | null;
  amount: number;
  count: number;
  bank_code: string | null;
  account_no: string | null;
  account_name: string | null;
  paid_at: string | null;
  paid_amount: number | null;
  orders: CompOrder[];
}

export interface CompMonth {
  month: string;
  payout_date: string;
  total: number;
  unmarked: number;
  masters: CompMaster[];
}

export async function adminCompMonth( month: string ): Promise<CompMonth> {
  const { data, error } = await supabase.rpc( 'admin_comp_month', { p_month: month });
  if ( error ) {
    throw new Error( error.message );
  }
  return data as CompMonth;
}

export async function adminCompMarkPaid( masterId: string, month: string, paid: boolean ) {
  const { error } = await supabase.rpc( 'admin_comp_mark_paid', { p_master: masterId, p_month: month, p_paid: paid });
  if ( error ) {
    throw new Error( error.message );
  }
}

export async function adminCompSettings(): Promise<{ cancel_comp_default: number; comp_payout_day: number }> {
  const { data, error } = await supabase.rpc( 'admin_comp_settings' );
  if ( error ) {
    throw new Error( error.message );
  }
  return data as { cancel_comp_default: number; comp_payout_day: number };
}

// 'YYYY-MM-DD' → 'M/D'
export const mdText = ( d: string ) => `${Number( d.slice( 5, 7 ))}/${Number( d.slice( 8, 10 ))}`;
// 'YYYY-MM-DD' → 'YYYY 年 M 月'
export const monthText = ( d: string ) => `${d.slice( 0, 4 )} 年 ${Number( d.slice( 5, 7 ))} 月`;
