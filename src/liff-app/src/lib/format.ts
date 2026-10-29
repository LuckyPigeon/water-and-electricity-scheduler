// 顯示用的時間格式：一律台北時間，不受手機時區影響
const WEEKDAYS = [ '日', '一', '二', '三', '四', '五', '六' ];
const SLOT_NAME: Record<string, string> = { '09': '上午', '13': '下午', '18': '晚上' };

export interface TaipeiParts {
  date: string; // 2026-10-14
  time: string; // 13:00
  m: number;
  d: number;
  wd: string; // 三
}

export function taipeiParts( iso: string | Date ): TaipeiParts {
  const f = new Intl.DateTimeFormat( 'en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format( typeof iso === 'string' ? new Date( iso ) : iso ); // 2026-10-14, 13:00
  const [ date, time ] = f.split( ', ' );
  const [ y, m, d ] = date.split( '-' ).map( Number );
  return { date, time, m, d, wd: WEEKDAYS[ new Date( Date.UTC( y, m - 1, d )).getUTCDay()]};
}

// timestamptz → 「10/14（三）下午 13:00–17:00」
export function slotText( start: string, end: string ): string {
  const s = taipeiParts( start );
  const e = taipeiParts( end );
  return `${s.m}/${s.d}（${s.wd}）${SLOT_NAME[ s.time.slice( 0, 2 )] ?? ''} ${s.time}–${e.time}`;
}

// 「10/14 13:05」；今天只顯示時間
export function shortTime( iso: string ): string {
  const p = taipeiParts( iso );
  const today = taipeiParts( new Date());
  return p.date === today.date ? p.time : `${p.m}/${p.d} ${p.time}`;
}

// 「09:40」
export function hhmm( iso: string ): string {
  return taipeiParts( iso ).time;
}

// 台北日期 YYYY-MM-DD；offsetDays：0 今天、1 明天
export function taipeiDate( offsetDays = 0 ): string {
  return taipeiParts( new Date( Date.now() + offsetDays * 86400_000 )).date;
}

// YYYY-MM-DD → 台北當天 00:00 與隔天 00:00（查某天的訂單用）
export function dayRange( date: string ): [ string, string ] {
  const start = Date.parse( `${date}T00:00:00+08:00` );
  return [ new Date( start ).toISOString(), new Date( start + 86400_000 ).toISOString()];
}

// YYYY-MM-DD → 「10/17（六）」，今天、明天加口語
export function dateLabel( date: string ): string {
  const p = taipeiParts( `${date}T12:00:00+08:00` );
  const base = `${p.m}/${p.d}（${p.wd}）`;
  if ( date === taipeiDate( 0 )) {
    return `今天 ${base}`;
  }
  if ( date === taipeiDate( 1 )) {
    return `明天 ${base}`;
  }
  return base;
}

export function minutesSince( iso: string ): number {
  return Math.max( 0, Math.round(( Date.now() - Date.parse( iso )) / 60000 ));
}

export interface PropertyInfo {
  building?: string;
  elevator?: boolean;
  floor?: number;
  age?: string;
}

export function propertyText( p: PropertyInfo | null | undefined ): string {
  if ( !p ) {
    return '';
  }
  return [
    p.building,
    p.elevator === undefined ? undefined : p.elevator ? '有電梯' : '無電梯',
    p.floor !== undefined && p.floor !== null ? ( p.floor < 0 ? `地下 ${-p.floor} 樓` : `${p.floor} 樓` ) : undefined,
    p.age ? `屋齡 ${p.age}` : undefined,
  ]
    .filter( Boolean )
    .join( '・' );
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending_dispatch: '待派單',
  dispatched: '已派出',
  accepted: '已接單',
  scheduled: '已排程',
  departed: '已出發',
  arrived: '已抵達',
  in_progress: '施工中',
  completed: '已完工',
  cancelled: '已取消',
};

// 訂單狀態文字；完工時勾了「只估價，未施工」（M-07）的單，狀態一樣是 completed，另外標示
export function orderStatusLabel( o: { status: string; estimate_only?: boolean | null }) {
  if ( o.status === 'completed' && o.estimate_only ) {
    return '只估價';
  }
  return ORDER_STATUS_LABEL[ o.status ] ?? o.status;
}

export const OFFER_RESPONSE_LABEL: Record<string, string> = {
  pending: '等待回應',
  accepted: '接單',
  declined: '拒絕',
  timeout: '逾時',
  unschedulable: '試排排不進',
  withdrawn: '撤回',
};
