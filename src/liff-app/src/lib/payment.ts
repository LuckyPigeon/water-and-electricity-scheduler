// 金流介面（《MVP實作計劃》第六章）：authorize / capture / void / charge
// MVP：假金流，呼叫資料庫函式 mock_authorize（005），不會真的扣款
// 封測：換成 TapPay（Edge Function），呼叫端不用改
import { supabase } from './supabase';

export const PREAUTH_AMOUNT = 300;
export const PLATFORM_FEE = 0; // 封測與 MVP 免媒合完成費
export const IS_MOCK = true;

export async function authorize( orderId: string ): Promise<string> {
  const { data, error } = await supabase.rpc( 'mock_authorize', { p_order_id: orderId });
  if ( error ) {
    throw new Error( '預授權失敗：' + error.message );
  }
  return data as string;
}
