// 聯絡方式提示（C-11、M-04，10/28 定案：基礎檢查就好）與提示紀錄（hint_events，供第八章分析）
// 提示不擋送出；送出時，對「曾經跳出過」的提示各寫一筆紀錄，still_present 表示送出時內容還在不在
import { supabase } from './supabase';

const CONTACT_PATTERNS: RegExp[] = [
  /09\d{2}[-\s]?\d{3}[-\s]?\d{3}/, // 手機 0912-345-678
  /0\d{1,2}[-\s)）]?\d{6,8}/, // 市話 04-23456789
  /\d{8,}/, // 連續 8 位以上數字
  /line|ｌｉｎｅ|賴/i,
  /(^|[^a-z])id([^a-z]|$)/i, // ID（不含 idea、video 這類英文字）
  /@[a-z0-9._-]{2,}/i, // @帳號
  /加我|私訊|打給我/,
];

export const CONTACT_HINT = '透過平台溝通，紀錄可作為糾紛證據；直接聯絡的內容平台無法協助處理。';

export function hasContact( text: string | null | undefined ): boolean {
  return Boolean( text ) && CONTACT_PATTERNS.some(( re ) => re.test( text! ));
}

export type HintKind = 'contact' | 'keyword';
export type HintField = 'slot_note' | 'master_note' | 'customer_note' | 'description';

export interface HintRecord {
  kind: HintKind;
  field: HintField;
  still_present: boolean;
}

// 寫入提示紀錄；失敗不影響主流程（只是少一筆分析資料）
export async function recordHints( orderId: string, hints: HintRecord[]): Promise<void> {
  if ( hints.length === 0 ) {
    return;
  }
  try {
    await supabase.from( 'hint_events' ).insert( hints.map(( h ) => ({ order_id: orderId, ...h })));
  } catch {
    /* 忽略 */
  }
}
