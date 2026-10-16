// 派單相關的後端呼叫：Edge Function dispatch（ORS 試排、LINE 推播）與資料庫函式（007）
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';

// Edge Function dispatch 的共用呼叫（W4 的排程、開工完工、取消也走這裡，見 lib/route.ts）
export async function invoke<T>( body: Record<string, unknown> ): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>( 'dispatch', { body });
  if ( !error && data ) {
    return data;
  }
  if ( error instanceof FunctionsHttpError ) {
    const detail = await error.context.json().catch(() => ({}));
    throw new Error( detail.detail || detail.error || '伺服器錯誤' );
  }
  throw new Error( '網路不穩，請稍後再試' );
}

// 案主送出預約或改時段後：請系統派給下一位師傅。
// 失敗也沒關係：每 5 分鐘的排程（tick）會補派，所以呼叫端不必等它、也不顯示錯誤。
export function kickDispatch( orderId: string ): Promise<unknown> {
  return invoke({ action: 'kick', order_id: orderId }).catch(( e ) => {
    console.warn( 'kick 失敗，交給排程補派', e );
  });
}

export type RespondOutcome =
  | 'accepted'
  | 'need_shorten'
  | 'unschedulable'
  | 'declined'
  | 'already_accepted'
  | 'timeout'
  | 'cancelled'
  | 'not_offered'
  | 'ors_error';

export interface RespondResult {
  outcome: RespondOutcome;
  tentative?: { order_id: string; arrival: string }[];
  default_duration?: number;
}

export const acceptOffer = ( orderId: string, duration: number, note: string ) =>
  invoke<RespondResult>({ action: 'respond', order_id: orderId, decision: 'accept', duration, note });

// 拒絕原因：slot 這個時段不行（案主改時段後可能再派給他）／order 不接這張單（不會再派給他）
export type DeclineScope = 'slot' | 'order';

export const declineOffer = ( orderId: string, scope: DeclineScope ) =>
  invoke<RespondResult>({ action: 'respond', order_id: orderId, decision: 'decline', scope });

export const reportUnable = ( orderId: string, reason: string ) =>
  invoke<{ outcome: 'recorded' | 'not_allowed' }>({ action: 'unable', order_id: orderId, reason });

export const orsSelftest = () => invoke<Record<string, unknown>>({ action: 'ors_selftest' });

// 時段頁「已排滿」：這一天每個時段是否還有師傅能接（資料庫估算，不呼叫 ORS）
// orderId：改時段時帶入，拒絕或逾時過這張單的師傅不算
export async function slotAvailability( args: {
  district: string;
  category: string;
  lat: number;
  lng: number;
  date: string;
  orderId?: string;
}): Promise<Record<string, boolean>> {
  const { data, error } = await supabase.rpc( 'slot_availability', {
    p_district: args.district,
    p_category: args.category,
    p_lat: args.lat,
    p_lng: args.lng,
    p_date: args.date,
    ...( args.orderId ? { p_order_id: args.orderId } : {}),
  });
  if ( error ) {
    throw new Error( '讀取時段狀態失敗：' + error.message );
  }
  const out: Record<string, boolean> = {};
  for ( const r of ( data ?? []) as { slot_code: string; available: boolean }[]) {
    out[ r.slot_code ] = r.available;
  }
  return out;
}

// 師傅「接單／拒絕」各種結果要顯示的話（M-03、M-04）
export const OUTCOME_TEXT: Record<RespondOutcome, string> = {
  accepted: '接單成功！最終路線與抵達時間以前一晚排程為準。',
  need_shorten: '調整後的施工時間排不進案主的時段，請縮短時間，或拒絕這張單。',
  unschedulable: '這張單排不進你當天的行程，已改派其他師傅，不影響你的紀錄。',
  declined: '你已拒絕這張單。',
  already_accepted: '你已接下這張單。',
  timeout: '這張單已超過回應時間，改派給其他師傅。',
  cancelled: '這張單已取消或暫停派單。',
  not_offered: '這張單沒有派給你。',
  ors_error: '路線服務暫時無法使用，請稍後再按一次接單。',
};
