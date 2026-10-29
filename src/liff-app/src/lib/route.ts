// W4：前一晚排程、開始施工／完工、案主取消、後台排程與取消標記
// 狀態流轉在資料庫（011）；推播與 ORS 在 Edge Function dispatch
import { invoke } from './dispatch';
import { supabase } from './supabase';

// 路線（daily_routes.stops）
export interface RouteStopOrder {
  type: 'order';
  seq: number;
  order_id: string;
  eta: string;
  arrival?: string;
  service_min?: number;
  lat?: number;
  lng?: number;
}
export interface RouteStopPersonal {
  type: 'personal';
  job_id: number;
  start: string;
  end: string;
  note?: string | null;
}
export type RouteStop = RouteStopOrder | RouteStopPersonal;

export interface DailyRoute {
  master_id: string;
  route_date: string;
  stops: RouteStop[];
  total_drive_min: number | null;
  generated_at: string;
  depart_at: string | null;
  failed_order_ids: string[];
  notified_at: string | null;
}

export const ROUTE_COLS = 'master_id, route_date, stops, total_drive_min, generated_at, depart_at, failed_order_ids, notified_at';

export const navUrl = ( lat: number, lng: number ) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

// 開始施工、完工（M-07）
export type StartOutcome = 'started' | 'already' | 'not_today' | 'not_allowed';
export const startWork = ( orderId: string ) =>
  invoke<{ outcome: StartOutcome }>({ action: 'start', order_id: orderId });

export type CompleteOutcome = 'completed' | 'already' | 'not_started' | 'not_allowed';
// estimateOnly：只估價，未施工（到場報價、案主不接受）；金流與一般完工相同
export const completeWork = ( orderId: string, amount: number | null, estimateOnly = false ) =>
  invoke<{ outcome: CompleteOutcome }>({ action: 'complete', order_id: orderId, amount, estimate_only: estimateOnly });

export const START_TEXT: Record<StartOutcome, string> = {
  started: '已開始施工。',
  already: '已經開始施工了。',
  not_today: '只能在預約當天按「開始施工」。',
  not_allowed: '這張單目前不能開始施工。',
};
export const COMPLETE_TEXT: Record<CompleteOutcome, string> = {
  completed: '已完工，預授權已解除，已通知案主。',
  already: '這張單已經完工了。',
  not_started: '請先按「開始施工」。',
  not_allowed: '這張單目前不能完工。',
};

// 案主取消（C-08）
export interface CancelQuote {
  can_cancel: boolean;
  fee: number;
  free_until: string;
  has_master: boolean;
  platform_fee: number;
  cancel_fee: number;
}

export async function myCancelQuote( orderId: string ): Promise<CancelQuote> {
  const { data, error } = await supabase.rpc( 'my_cancel_quote', { p_order_id: orderId });
  if ( error ) {
    throw new Error( '讀取取消費用失敗：' + error.message );
  }
  return data as CancelQuote;
}

export type CancelOutcome = 'cancelled' | 'already' | 'not_allowed' | 'not_found' | 'fee_changed';
export const cancelOrder = ( orderId: string, reason: string, expectedFee: number ) =>
  invoke<{ outcome: CancelOutcome; fee: number }>({
    action: 'cancel', order_id: orderId, reason, expected_fee: expectedFee,
  });

export const CANCEL_REASONS = [
  '時間不方便',
  '問題已自行解決',
  '找到其他師傅',
  '想改時間（會重新預約）',
  '師傅請我取消、改私下付款',
  '其他',
];

// 後台（A-02、A-04、S-03）
export const scheduleDate = ( date: string ) =>
  invoke<{ date: string; results: Record<string, unknown>[]}>({ action: 'schedule', date });

export const orsStress = ( masters: number, orders: number ) =>
  invoke<Record<string, unknown>>({ action: 'ors_stress', masters, orders });

export interface CancelRow {
  order_id: string;
  category: string;
  district: string;
  slot_start: string;
  slot_end: string;
  cancelled_at: string;
  cancel_reason: string | null;
  cancel_fee: number | null;
  cancelled_by: string;
  cancel_type: CancelType | null;
  cancel_comp_due: number | null;
  master_id: string | null;
  master_name: string | null;
  customer_id: string;
  customer_name: string | null;
  in_slot: boolean;
  late: boolean;
  master_cancelled: number;
  master_accepted: number;
  pair_count: number;
}
export type CancelType = 'legit' | 'suspicious' | 'customer_unreachable' | 'master_cancelled';
export const CANCEL_TYPE_LABEL: Record<CancelType, string> = {
  legit: '正當',
  suspicious: '可疑',
  customer_unreachable: '案主失聯',
  master_cancelled: '師傅取消',
};

export async function adminCancelList( days = 30 ): Promise<CancelRow[]> {
  const { data, error } = await supabase.rpc( 'admin_cancel_list', { p_days: days });
  if ( error ) {
    throw new Error( error.message );
  }
  return ( data ?? []) as CancelRow[];
}

export async function adminMarkCancel( orderId: string, type: CancelType | null, compDue: number | null ) {
  const { error } = await supabase.rpc( 'admin_mark_cancel', { p_order_id: orderId, p_type: type, p_comp_due: compDue });
  if ( error ) {
    throw new Error( error.message );
  }
}
