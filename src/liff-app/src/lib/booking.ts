// 預約日期與時段規則（與資料庫 check_booking() 一致，見 003／006；送出前仍會呼叫 check_booking 由資料庫最後把關）
// 一律用台北時間計算，不受手機時區設定影響

export const MAX_DAYS = 7; // 預授權有效天數（待 TapPay 確認）
// 隔天時段只開放到 19:00：到 21:00 前的 2 小時可以派單（30 分鐘時限，約輪 4 位師傅）。
// 免費取消的界線仍是前一晚 21:00，與此無關。
export const BOOKING_CUTOFF_HOUR = 19;

const WEEKDAYS = [ '日', '一', '二', '三', '四', '五', '六' ];

export interface TaipeiNow {
  date: string; // YYYY-MM-DD
  hour: number;
}

export function taipeiNow( at = new Date()): TaipeiNow {
  const parts = new Intl.DateTimeFormat( 'en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts( at );
  const get = ( t: string ) => parts.find(( p ) => p.type === t )?.value ?? '';
  return { date: `${get( 'year' )}-${get( 'month' )}-${get( 'day' )}`, hour: Number( get( 'hour' ))};
}

export function addDays( date: string, days: number ): string {
  const [ y, m, d ] = date.split( '-' ).map( Number );
  return new Date( Date.UTC( y, m - 1, d + days )).toISOString().slice( 0, 10 );
}

export interface BookableDate {
  date: string; // YYYY-MM-DD
  md: string; // 10/10
  weekday: string; // 六
  relative?: string; // 明天、後天
}

export function bookableDates( now = taipeiNow()): { dates: BookableDate[]; tomorrowClosed: boolean } {
  const tomorrowClosed = now.hour >= BOOKING_CUTOFF_HOUR;
  const first = tomorrowClosed ? 2 : 1;
  const dates: BookableDate[] = [];
  for ( let i = first; i <= MAX_DAYS; i++ ) {
    const date = addDays( now.date, i );
    const [ y, m, d ] = date.split( '-' ).map( Number );
    dates.push({
      date,
      md: `${m}/${d}`,
      weekday: WEEKDAYS[ new Date( Date.UTC( y, m - 1, d )).getUTCDay()],
      relative: i === 1 ? '明天' : i === 2 ? '後天' : undefined,
    });
  }
  return { dates, tomorrowClosed };
}

// '09:00:00' → '09:00'
export const hhmm = ( t: string ) => t.slice( 0, 5 );

// 台北時間的 timestamptz 字串，例：2026-10-10T13:00:00+08:00
export const taipeiIso = ( date: string, time: string ) => `${date}T${hhmm( time )}:00+08:00`;

// 10/11（日）下午 13:00–17:00
export function formatSlot( slot: { start: string; end: string; name: string }): string {
  const date = slot.start.slice( 0, 10 );
  const [ y, m, d ] = date.split( '-' ).map( Number );
  const wd = WEEKDAYS[ new Date( Date.UTC( y, m - 1, d )).getUTCDay()];
  return `${m}/${d}（${wd}）${slot.name} ${slot.start.slice( 11, 16 )}–${slot.end.slice( 11, 16 )}`;
}
