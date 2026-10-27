// 時段備註、補充說明、補充資訊的共用文字與字數上限（C-04、C-11、M-03、M-04、M-06）
import type { Building } from '../order/draft';
import { dayInfo, type Calendar } from './calendar';

export const SLOT_NOTE_MAX = 50;
export const MASTER_NOTE_MAX = 100;
export const CUSTOMER_NOTE_MAX = 100;

// 案主時段頁：備註欄下方
export const SLOT_NOTE_HINT = '僅供師傅參考，抵達時間仍以整個時段為準。';

// 師傅接單頁：備註旁 ⓘ
export const OFFER_SLOT_NOTE_TIP = [
  '案主備註只供參考，系統排程不會照備註的時間排。',
  '・這個時段你只有這一單，或這張多半會是最後一站：照備註時間到就好。',
  '・後面還有別的單，照備註時間到可能讓其他案主超過時段：建議選「這個時段不行」。',
];

// 師傅路線頁：備註旁 ⓘ
export const ROUTE_SLOT_NOTE_TIP = [
  '系統排的預計時間沒有考慮備註。',
  '要照備註時間到，請確認後面每一站仍在各自的時段內；來不及時按「會晚到」通知下一位案主（之後的更新會加上這個按鈕，目前請聯絡平台）。',
];

// 選了晚上時段或假日時的提醒（C-04）
export function slotReminders( date: string, slotCode: string, building?: Building, cal?: Calendar ): string[] {
  const day = dayInfo( date, cal );
  const evening = slotCode === 'evening';
  const out: string[] = [];
  if ( day.holiday ) {
    out.push(
      `這天是假日（${day.name ?? `週${day.weekday}`}）：部分師傅假日會加收費用，實際以師傅報價為準。` +
      '假日 12:00～14:00 不能使用電鑽等動力機具施工。大樓、公寓請先向管委會確認可以施工的時間。',
    );
    if ( evening ) {
      out.push( '晚上時段也一樣：部分師傅晚上會加收費用，實際以師傅報價為準。' );
    }
  } else if ( evening ) {
    out.push( '部分師傅晚上會加收費用，實際以師傅報價為準。' );
    // 假日的說明已經提到管委會；平日晚上才另外提示社區規定
    if ( building === '公寓' || building === '電梯大樓' ) {
      out.push( '請確認社區規定的施工時間。' );
    }
  }
  return out;
}
