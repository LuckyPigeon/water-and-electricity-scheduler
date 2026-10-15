// =====================================================================
// Edge Function: dispatch（W3 派單）
// 狀態流轉都在資料庫函式（007_dispatch.sql）；這裡負責呼叫 ORS、發 LINE 推播。
//
// 請求（POST JSON）
//   { action: "kick", order_id }                      案主送出預約或改時段後：派給下一位師傅
//   { action: "respond", order_id, decision: "accept", duration, note }
//                                                     師傅接單：ORS 試排，排得進才算接單成功
//   { action: "respond", order_id, decision: "decline", scope: "slot" | "order" }
//                                                     師傅拒絕（這個時段不行／不接這張單）→ 改派下一位
//   { action: "unable", order_id, reason }            師傅「無法前往」（L1 提示型：記錄＋通知管理者）
//   { action: "ors_selftest" }                        管理者：測 ORS 是否接受 speed_factor／自訂矩陣
//   { action: "tick" }                                pg_cron 每 5 分鐘（header x-cron-secret）：
//                                                     21:00 截止、沒有師傅能接的單重新檢查、逾時改派、自動撤單
//
// 派不出去時（dispatch_next 回 no_candidate）
//   改時段還有空檔 → 推播案主「請改選時段」
//   改時段也沒有師傅能接（no_master_until 有值）→ 推播管理者協助安排、推播案主「平台協助安排中，到期自動取消不收費」
//
// respond 的回應 outcome（前端依此顯示）
//   accepted          接單成功（附暫定路線 tentative）
//   need_shorten      師傅把施工時間調長後排不進案主時段 → 請縮短或拒絕
//   unschedulable     沒調長也排不進（系統估錯）→ 已改派，不算拒絕
//   declined          已拒絕
//   already_accepted  連按兩次：已經是你的單
//   timeout           已超過回應時間，改派給其他師傅
//   cancelled         案主已取消或暫停派單
//   not_offered       這張單沒有派給你
//   ors_error         路線服務暫時無法使用，請稍後再按一次（狀態不變）
//
// 需要的 Secrets（Dashboard → Edge Functions → Secrets）：
//   LINE_CHANNEL_ACCESS_TOKEN  Messaging API channel 的 Channel access token（長期）
//   ORS_API_KEY                OpenRouteService API key
//   LIFF_URL                   推播按鈕開啟的 LIFF 網址，例：https://liff.line.me/2011777498-RK48dV05
//                              （開發期用 dev 的 LIFF；同學測試時改成正式 LIFF）
//   CRON_SECRET                與 008 的 Vault 密鑰相同的隨機字串
//   ORS_TRAVEL_MODE            選填：speed_factor（預設）或 matrix，依 ors_selftest 結果設定
//   ALLOWED_ORIGINS            與其他函式共用
// SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY 由 Supabase 自動提供。
//
// 部署時「Verify JWT」關閉：pg_cron 呼叫 tick 時沒有使用者 JWT（改用 CRON_SECRET 驗證）；
// 其他動作在函式內用 auth.getUser() 驗證登入者。
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get( 'SUPABASE_URL' ) ?? '';
const SERVICE_ROLE_KEY = Deno.env.get( 'SUPABASE_SERVICE_ROLE_KEY' ) ?? '';
const LINE_TOKEN = Deno.env.get( 'LINE_CHANNEL_ACCESS_TOKEN' ) ?? '';
const ORS_KEY = Deno.env.get( 'ORS_API_KEY' ) ?? '';
const LIFF_URL = ( Deno.env.get( 'LIFF_URL' ) ?? '' ).replace( /\/$/, '' );
const CRON_SECRET = Deno.env.get( 'CRON_SECRET' ) ?? '';
const ORS_TRAVEL_MODE = ( Deno.env.get( 'ORS_TRAVEL_MODE' ) ?? 'speed_factor' ) as TravelMode;
const ALLOWED_ORIGINS = ( Deno.env.get( 'ALLOWED_ORIGINS' ) ?? '' )
  .split( ',' )
  .map(( s ) => s.trim().replace( /\/$/, '' ))
  .filter( Boolean );

function corsHeaders( origin: string | null ): Record<string, string> {
  let allow = '*';
  if ( ALLOWED_ORIGINS.length > 0 ) {
    allow = origin && ALLOWED_ORIGINS.includes( origin ) ? origin : ALLOWED_ORIGINS[ 0 ];
  }
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const db = createClient( SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

class HttpError extends Error {
  constructor( public status: number, public code: string, message?: string ) {
    super( message ?? code );
  }
}

// ---------------------------------------------------------------------
// 進入點
// ---------------------------------------------------------------------
Deno.serve( async ( req: Request ) => {
  const cors = corsHeaders( req.headers.get( 'origin' ));
  const json = ( body: unknown, status = 200 ) =>
    new Response( JSON.stringify( body ), { status, headers: { ...cors, 'Content-Type': 'application/json' }});

  if ( req.method === 'OPTIONS' ) {
    return new Response( 'ok', { headers: cors });
  }
  if ( req.method !== 'POST' ) {
    return json({ error: 'method_not_allowed' }, 405 );
  }
  if ( !SUPABASE_URL || !SERVICE_ROLE_KEY ) {
    return json({ error: 'server_not_configured' }, 500 );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const action = String( body?.action ?? '' );

    if ( action === 'tick' ) {
      if ( !CRON_SECRET || req.headers.get( 'x-cron-secret' ) !== CRON_SECRET ) {
        throw new HttpError( 401, 'bad_cron_secret' );
      }
      return json( await tick());
    }

    const user = await currentUser( req );
    switch ( action ) {
      case 'kick':
        return json( await kick( user, uuid( body.order_id )));
      case 'respond':
        return json( await respond( user, uuid( body.order_id ), body ));
      case 'unable':
        return json( await unable( user, uuid( body.order_id ), String( body.reason ?? '' )));
      case 'ors_selftest':
        if ( user.role !== 'admin' ) {
          throw new HttpError( 403, 'admin_only' );
        }
        return json( await orsSelftest());
      default:
        throw new HttpError( 400, 'unknown_action' );
    }
  } catch ( e ) {
    if ( e instanceof HttpError ) {
      return json({ error: e.code, detail: e.message }, e.status );
    }
    console.error( e );
    return json({ error: 'unexpected', detail: String( e )}, 500 );
  }
});

function uuid( v: unknown ): string {
  const s = String( v ?? '' );
  if ( !/^[0-9a-f-]{36}$/i.test( s )) {
    throw new HttpError( 400, 'bad_order_id' );
  }
  return s;
}

interface Me {
  id: string;
  role: 'customer' | 'master' | 'admin';
}

async function currentUser( req: Request ): Promise<Me> {
  const token = ( req.headers.get( 'authorization' ) ?? '' ).replace( /^Bearer\s+/i, '' );
  if ( !token ) {
    throw new HttpError( 401, 'not_logged_in' );
  }
  const { data, error } = await db.auth.getUser( token );
  if ( error || !data.user ) {
    throw new HttpError( 401, 'not_logged_in' );
  }
  const { data: row } = await db.from( 'users' ).select( 'id, role' ).eq( 'id', data.user.id ).single();
  if ( !row ) {
    throw new HttpError( 401, 'no_user_row' );
  }
  return row as Me;
}

async function rpc<T = unknown>( fn: string, args: Record<string, unknown> ): Promise<T> {
  const { data, error } = await db.rpc( fn, args );
  if ( error ) {
    throw new Error( `${fn}: ${error.message}` );
  }
  return data as T;
}

// ---------------------------------------------------------------------
// 派單：挑下一位師傅並推播；沒有候選師傅 → 推播案主改時段或撤單
// ---------------------------------------------------------------------
interface DispatchResult {
  outcome: 'offered' | 'no_candidate' | 'skipped';
  master_line_user_id?: string;
  customer_line_user_id?: string;
  deadline_at?: string;
  category?: string;
  district?: string;
  slot_start?: string;
  slot_end?: string;
  reason?: 'cutoff' | 'slot_full';
  no_master_until?: string | null; // 有值 = 改時段也沒有師傅能接，到這個時間自動撤單
  admin_line_user_ids?: string[];
}

async function dispatchOrder( orderId: string ) {
  const r = await rpc<DispatchResult>( 'dispatch_next', { p_order_id: orderId });
  if ( r.outcome === 'offered' && r.master_line_user_id ) {
    await push( r.master_line_user_id, [ offerFlex( orderId, r )]);
  } else if ( r.outcome === 'no_candidate' ) {
    await notifyNoCandidate( orderId, r );
  }
  return { order_id: orderId, outcome: r.outcome, reason: r.reason, no_master: Boolean( r.no_master_until )};
}

// 派不出去：改時段還有空檔 → 請案主改時段；改時段也沒人能接 → 先請管理者協助，案主等平台安排或自行取消
async function notifyNoCandidate( orderId: string, r: DispatchResult ) {
  if ( !r.no_master_until ) {
    await push( r.customer_line_user_id ?? '', [ rescheduleFlex( orderId, r.slot_start!, r.slot_end! )]);
    return;
  }
  await push( r.customer_line_user_id ?? '', [ noMasterFlex( orderId, r.no_master_until )]);
  const why = r.reason === 'cutoff' ? '21:00 派單截止前沒有師傅接' : '這個時段沒有師傅能接';
  const text = `【沒有師傅能接】\n訂單 ${orderId.slice( 0, 8 ).toUpperCase()}｜${r.category ?? ''}｜${r.district ?? ''}\n` +
    `${slotText( r.slot_start!, r.slot_end! )}\n${why}，預授權期限內改時段也沒有師傅有空檔。\n` +
    `${deadlineText( r.no_master_until )} 前沒安排好，系統會自動取消（不收費）。\n` +
    '可以請師傅開放可接時段或調整私人行程；有空檔後系統會自動重新派單，或通知案主改時段。';
  for ( const id of r.admin_line_user_ids ?? []) {
    await push( id, [{ type: 'text', text }]);
  }
}

async function kick( user: Me, orderId: string ) {
  const { data: o } = await db.from( 'orders' ).select( 'customer_id' ).eq( 'id', orderId ).maybeSingle();
  if ( !o ) {
    throw new HttpError( 404, 'order_not_found' );
  }
  if ( o.customer_id !== user.id && user.role !== 'admin' ) {
    throw new HttpError( 403, 'not_your_order' );
  }
  return dispatchOrder( orderId );
}

// ---------------------------------------------------------------------
// 師傅回覆
// ---------------------------------------------------------------------
async function respond( user: Me, orderId: string, body: Record<string, unknown> ) {
  const decision = body.decision;

  if ( decision === 'decline' ) {
    const scope = body.scope;
    if ( scope !== 'slot' && scope !== 'order' ) {
      throw new HttpError( 400, 'bad_scope', '請選擇拒絕原因' );
    }
    const r = await rpc<{ outcome: string }>( 'offer_release', {
      p_order_id: orderId, p_master: user.id, p_response: 'declined', p_scope: scope,
      p_note: scope === 'slot' ? '師傅拒絕：這個時段不行' : '師傅拒絕：不接這張單',
    });
    if ( r.outcome === 'declined' || r.outcome === 'timeout' ) {
      await dispatchOrder( orderId );
    }
    return r;
  }
  if ( decision !== 'accept' ) {
    throw new HttpError( 400, 'bad_decision' );
  }

  const duration = Math.round( Number( body.duration ));
  if ( !Number.isFinite( duration ) || duration < 10 || duration > 600 ) {
    throw new HttpError( 400, 'bad_duration', '施工時間要在 10～600 分鐘之間' );
  }
  const note = typeof body.note === 'string' ? body.note.slice( 0, 500 ) : null;

  const state = await rpc<string>( 'offer_state', { p_order_id: orderId, p_master: user.id });
  if ( state !== 'ok' ) {
    // 逾時但 tick 還沒處理：順便收回並改派，畫面顯示「已超過回應時間」
    if ( state === 'timeout' ) {
      const r = await rpc<{ outcome: string }>( 'offer_release', {
        p_order_id: orderId, p_master: user.id, p_response: 'timeout', p_note: '30 分鐘未回應',
      });
      if ( r.outcome === 'timeout' ) {
        await dispatchOrder( orderId );
      }
    }
    return { outcome: state };
  }

  const payload = await rpc<TrialPayload>( 'trial_payload', {
    p_order_id: orderId, p_master: user.id, p_duration: duration,
  });
  const lengthened = duration > ( payload.default_duration ?? duration );
  const estimatedOk = Boolean( payload.estimate?.ok );

  let trial: TrialResult;
  try {
    trial = await orsTrial( payload, ORS_TRAVEL_MODE );
  } catch ( e ) {
    await rpc( 'record_trial', {
      p_order_id: orderId, p_master: user.id, p_estimated_ok: estimatedOk, p_ors_ok: null,
      p_duration: duration, p_lengthened: lengthened, p_outcome: 'ors_error', p_detail: { error: String( e )},
    });
    return { outcome: 'ors_error' };
  }

  const detail = { unassigned: trial.unassigned, tentative: trial.tentative, mode: ORS_TRAVEL_MODE };
  const record = ( outcome: string ) =>
    rpc( 'record_trial', {
      p_order_id: orderId, p_master: user.id, p_estimated_ok: estimatedOk, p_ors_ok: trial.ok,
      p_duration: duration, p_lengthened: lengthened, p_outcome: outcome, p_detail: detail,
    });

  if ( trial.ok ) {
    const r = await rpc<{ outcome: string; customer_line_user_id?: string }>( 'offer_accept', {
      p_order_id: orderId, p_master: user.id, p_duration: duration, p_note: note,
    });
    if ( r.outcome !== 'accepted' ) {
      return { outcome: r.outcome };
    }
    await record( 'accepted' );
    if ( r.customer_line_user_id ) {
      await push( r.customer_line_user_id, [{ type: 'text', text: acceptedText( payload.order )}]);
    }
    return { outcome: 'accepted', tentative: trial.tentative };
  }

  if ( lengthened ) {
    // 師傅自己的判斷：讓他縮短或拒絕，訂單仍是他的
    await record( 'need_shorten' );
    return { outcome: 'need_shorten', default_duration: payload.default_duration };
  }

  // 沒調長也排不進：系統估錯，自動改派，不算師傅拒絕
  await record( 'unschedulable' );
  const r = await rpc<{ outcome: string }>( 'offer_release', {
    p_order_id: orderId, p_master: user.id, p_response: 'unschedulable', p_note: '接單試排排不進',
  });
  if ( r.outcome === 'unschedulable' || r.outcome === 'timeout' ) {
    await dispatchOrder( orderId );
  }
  return { outcome: 'unschedulable' };
}

// ---------------------------------------------------------------------
// 無法前往（L1）：記錄＋推播管理者
// ---------------------------------------------------------------------
async function unable( user: Me, orderId: string, reason: string ) {
  const r = await rpc<{ outcome: string; admin_line_user_ids?: string[]}>( 'master_unable', {
    p_order_id: orderId, p_master: user.id, p_reason: reason,
  });
  if ( r.outcome === 'recorded' ) {
    const { data: o } = await db.from( 'orders' )
      .select( 'slot_start, slot_end, district, address' ).eq( 'id', orderId ).single();
    const text = `【師傅無法前往】\n訂單 ${orderId.slice( 0, 8 ).toUpperCase()}\n` +
      `${o ? slotText( o.slot_start, o.slot_end ) + '｜' + o.address : ''}\n原因：${reason.trim()}\n` +
      '請聯繫案主處理（L2 自動流程上線前）。';
    for ( const id of r.admin_line_user_ids ?? []) {
      await push( id, [{ type: 'text', text }]);
    }
  }
  return { outcome: r.outcome };
}

// ---------------------------------------------------------------------
// tick（pg_cron 每 5 分鐘）
// ---------------------------------------------------------------------
async function tick() {
  const result: Record<string, unknown> = {};

  // 1. 21:00 派單截止：隔天還沒有人接 → 推播案主改時段或撤單（改時段也沒人能接 → 先通知管理者）
  const cut = await rpc<{ order_id: string; info: DispatchResult }[]>( 'dispatch_cutoff_sweep', {});
  for ( const c of cut ) {
    await notifyNoCandidate( c.order_id, c.info );
  }
  result.cutoff = cut.length;

  // 2. 「沒有師傅能接」的單重新檢查：原時段有人能接 → 下一步重新派單；有其他時段可選 → 推播案主改時段
  const rechecked = await rpc<{ order_id: string; kind: 'redispatch' | 'reschedule'; info: DispatchResult }[]>(
    'no_master_recheck', {},
  );
  for ( const c of rechecked ) {
    if ( c.kind === 'reschedule' ) {
      await push( c.info.customer_line_user_id ?? '', [ rescheduleFlex( c.order_id, c.info.slot_start!, c.info.slot_end!, true )]);
    }
  }
  result.rechecked = rechecked.map(( c ) => ({ order_id: c.order_id, kind: c.kind }));

  // 3. 逾時改派、待派單補派（含上一步原時段又有人能接的單）
  const expired = await rpc<string[]>( 'dispatch_expire', {});
  const ids = [ ...new Set( expired )]; // 保險起見去掉重複的訂單 id
  const dispatched = [];
  for ( const id of ids ) {
    try {
      const r = await dispatchOrder( id );
      dispatched.push( r );
    } catch ( e ) {
      dispatched.push({ order_id: id, error: String( e )});
    }
  }
  result.dispatched = dispatched;

  // 4. 自動撤單：案主一直沒回應（原時段開始前）、或沒有師傅能接且平台沒能在期限內安排
  const cancelled = await rpc<{ order_id: string; customer_line_user_id: string; no_master: boolean }[]>(
    'auto_cancel_unanswered', {},
  );
  for ( const c of cancelled ) {
    await push( c.customer_line_user_id, [{
      type: 'text',
      text: c.no_master
        ? '很抱歉，目前這一區暫時沒有師傅能接這類工作，已為您取消預約，不收任何費用，預授權已解除' +
          '（額度釋放時間依發卡銀行而定）。之後有師傅加入或空出時間，歡迎再預約。'
        : '您的預約因為沒有師傅排得進、且在時段開始前沒有收到您的回覆，系統已自動取消，不收任何費用，預授權已解除' +
          '（額度釋放時間依發卡銀行而定）。',
    }]);
  }
  result.auto_cancelled = cancelled.length;
  return result;
}

// =====================================================================
// ORS 試排（接單時；W4 前一晚排程共用 buildOrsProblem）
//   - 時間一律用「當天台北 00:00 起算的秒數」
//   - 緩衝放進最佳化本身：施工邊界時間 → job.service；每站 10 分 → job.setup；
//     行車 ×1.3 → vehicle.speed_factor = 1/1.3（或 matrix 模式：自取車程 ×1.3 後傳入）
//   - 案主時段 → job.time_windows（硬性限制，排不進就是 unassigned）
//   - 私人行程 → vehicle.breaks（固定時間）；沒有地點者開始提前 30 分、service 加 60 分
// =====================================================================
type TravelMode = 'speed_factor' | 'matrix';

interface TrialOrder {
  id: string;
  lat: number;
  lng: number;
  duration: number;
  slot_start: string;
  slot_end: string;
}
interface TrialPayload {
  date: string;
  start: { lat: number; lng: number };
  stop_buffer_min: number;
  no_location_buffer_min: number;
  order: TrialOrder;
  others: TrialOrder[];
  personal: { id: number; start: string; end: string; has_location: boolean }[];
  estimate: { ok: boolean };
  default_duration: number | null;
}
interface TrialResult {
  ok: boolean;
  unassigned: string[]; // 訂單 id
  tentative: { order_id: string; arrival: string }[]; // 暫定抵達時間 HH:MM
}

const DRIVE_FACTOR = 1.3;
const boundaryMin = ( d: number ) => Math.max( Math.ceil( d * 1.2 ), d + 15 );

function dayStartMs( date: string ): number {
  return Date.parse( `${date}T00:00:00+08:00` );
}
const secOfDay = ( date: string, iso: string ) => Math.round(( Date.parse( iso ) - dayStartMs( date )) / 1000 );
const hhmmOfSec = ( s: number ) =>
  `${String( Math.floor( s / 3600 )).padStart( 2, '0' )}:${String( Math.floor(( s % 3600 ) / 60 )).padStart( 2, '0' )}`;

export function buildOrsProblem( p: TrialPayload, mode: TravelMode ) {
  const orders = [ ...p.others, p.order ];
  const daySec = 24 * 3600;
  const locations = [[ p.start.lng, p.start.lat ], ...orders.map(( o ) => [ o.lng, o.lat ])];

  const jobs = orders.map(( o, i ) => ({
    id: i + 1,
    ...( mode === 'matrix' ? { location_index: i + 1 } : { location: [ o.lng, o.lat ]}),
    setup: p.stop_buffer_min * 60,
    service: boundaryMin( o.duration ) * 60,
    time_windows: [[ secOfDay( p.date, o.slot_start ), secOfDay( p.date, o.slot_end )]],
  }));

  const breaks = p.personal
    .map(( j, i ) => {
      const buf = j.has_location ? 0 : p.no_location_buffer_min * 60;
      const s = Math.max( 0, secOfDay( p.date, j.start ) - buf );
      const e = Math.min( daySec, secOfDay( p.date, j.end ) + buf );
      return { id: i + 1, time_windows: [[ s, s ]], service: Math.max( 0, e - s )};
    })
    .filter(( b ) => b.service > 0 );

  const vehicle: Record<string, unknown> = {
    id: 1,
    profile: 'driving-car',
    ...( mode === 'matrix' ? { start_index: 0 } : { start: [ p.start.lng, p.start.lat ]}),
    time_window: [ 7 * 3600, daySec - 1 ],
    ...( breaks.length ? { breaks } : {}),
    ...( mode === 'speed_factor' ? { speed_factor: Math.round(( 1 / DRIVE_FACTOR ) * 100 ) / 100 } : {}),
  };

  return { problem: { jobs, vehicles: [ vehicle ]}, orders, locations };
}

async function orsFetch( path: string, body: unknown ) {
  if ( !ORS_KEY ) {
    throw new Error( 'ORS_API_KEY not set' );
  }
  const res = await fetch( `https://api.openrouteservice.org${path}`, {
    method: 'POST',
    headers: { Authorization: ORS_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify( body ),
  });
  const text = await res.text();
  if ( !res.ok ) {
    throw new Error( `ORS ${path} ${res.status}: ${text.slice( 0, 300 )}` );
  }
  return JSON.parse( text );
}

async function orsTrial( p: TrialPayload, mode: TravelMode ): Promise<TrialResult> {
  const { problem, orders, locations } = buildOrsProblem( p, mode );
  if ( mode === 'matrix' ) {
    const m = await orsFetch( '/v2/matrix/driving-car', { locations, metrics: [ 'duration' ]});
    const durations = ( m.durations as number[][]).map(( row ) => row.map(( d ) => Math.round( d * DRIVE_FACTOR )));
    ( problem as Record<string, unknown> ).matrices = { 'driving-car': { durations }};
  }
  const r = await orsFetch( '/optimization', problem );
  const unassigned = (( r.unassigned ?? []) as { id: number }[])
    .map(( u ) => orders[ u.id - 1 ]?.id )
    .filter( Boolean );
  const steps = ( r.routes?.[ 0 ]?.steps ?? []) as { type: string; id?: number; arrival: number }[];
  const tentative = steps
    .filter(( s ) => s.type === 'job' )
    .map(( s ) => ({ order_id: orders[( s.id ?? 0 ) - 1 ]?.id, arrival: hhmmOfSec( s.arrival )}));
  return { ok: unassigned.length === 0 && ( r.routes?.length ?? 0 ) > 0, unassigned, tentative };
}

// 管理者測試：ORS 公開 API 接不接受 speed_factor／setup／自訂矩陣（計劃第六章 W3 待實測）
async function orsSelftest() {
  const today = new Intl.DateTimeFormat( 'en-CA', { timeZone: 'Asia/Taipei' }).format( new Date());
  const at = ( h: string ) => `${today}T${h}:00+08:00`;
  const p: TrialPayload = {
    date: today,
    start: { lat: 24.1631, lng: 120.6406 }, // 台中市政府附近
    stop_buffer_min: 10,
    no_location_buffer_min: 30,
    order: { id: 'b', lat: 24.1505, lng: 120.6845, duration: 45, slot_start: at( '13:00' ), slot_end: at( '17:00' )}, // 台中車站附近
    others: [{ id: 'a', lat: 24.1797, lng: 120.6006, duration: 30, slot_start: at( '09:00' ), slot_end: at( '12:00' )}], // 逢甲附近
    personal: [{ id: 1, start: at( '12:00' ), end: at( '13:00' ), has_location: false }],
    estimate: { ok: true },
    default_duration: 45,
  };
  const out: Record<string, unknown> = { current_mode: ORS_TRAVEL_MODE };
  for ( const mode of [ 'speed_factor', 'matrix' ] as TravelMode[]) {
    try {
      out[ mode ] = { ok: true, result: await orsTrial( p, mode )};
    } catch ( e ) {
      out[ mode ] = { ok: false, error: String( e )};
    }
  }
  return out;
}

// =====================================================================
// LINE 推播
// =====================================================================
type LineMessage = Record<string, unknown>;

async function push( to: string, messages: LineMessage[]) {
  if ( !LINE_TOKEN || !to ) {
    console.warn( 'push skipped', { hasToken: Boolean( LINE_TOKEN ), to });
    return;
  }
  try {
    const res = await fetch( 'https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { Authorization: `Bearer ${LINE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, messages }),
    });
    if ( !res.ok ) {
      console.error( 'push failed', res.status, await res.text());
    }
  } catch ( e ) {
    console.error( 'push error', e ); // 推播失敗不影響狀態流轉；師傅也能從 LIFF 首頁看到派單
  }
}

const WEEKDAYS = [ '日', '一', '二', '三', '四', '五', '六' ];
const SLOT_NAME: Record<string, string> = { '09': '上午', '13': '下午', '18': '晚上' };

function taipeiParts( iso: string ) {
  const f = new Intl.DateTimeFormat( 'en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format( new Date( iso )); // 2026-10-14, 13:00
  const [ d, t ] = f.split( ', ' );
  const [ y, m, dd ] = d.split( '-' ).map( Number );
  return { m, d: dd, wd: WEEKDAYS[ new Date( Date.UTC( y, m - 1, dd )).getUTCDay()], t };
}

// 10/14（三）下午 13:00–17:00
export function slotText( start: string, end: string ) {
  const s = taipeiParts( start );
  const e = taipeiParts( end );
  return `${s.m}/${s.d}（${s.wd}）${SLOT_NAME[ s.t.slice( 0, 2 )] ?? ''} ${s.t}–${e.t}`;
}

function deadlineText( iso: string ) {
  const p = taipeiParts( iso );
  const today = taipeiParts( new Date().toISOString());
  return p.m === today.m && p.d === today.d ? p.t : `${p.m}/${p.d} ${p.t}`;
}

const liffLink = ( path: string ) => `${LIFF_URL}${path}`;

function offerFlex( orderId: string, r: DispatchResult ): LineMessage {
  const slot = slotText( r.slot_start!, r.slot_end! );
  return {
    type: 'flex',
    altText: `新派單：${r.category}｜${r.district}｜${slot}`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'text', text: '新派單', weight: 'bold', size: 'xl', color: '#06C755' },
          { type: 'text', text: r.category ?? '', weight: 'bold', size: 'lg', wrap: true },
          { type: 'text', text: `${r.district}｜${slot}`, size: 'sm', wrap: true },
          {
            type: 'text', size: 'xs', color: '#888888', wrap: true, margin: 'md',
            text: `請在 ${deadlineText( r.deadline_at! )} 前回覆，逾時會改派給其他師傅。打開可看照片、影片與房屋資訊。`,
          },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{
          type: 'button', style: 'primary', color: '#06C755',
          action: { type: 'uri', label: '查看並回覆', uri: liffLink( `/offers/${orderId}` )},
        }],
      },
    },
  };
}

// fresh：原本「沒有師傅能接」，平台安排後有其他時段可選了
function rescheduleFlex( orderId: string, start: string, end: string, fresh = false ): LineMessage {
  const slot = slotText( start, end );
  return {
    type: 'flex',
    altText: fresh
      ? '有師傅可以接您的預約了，請改選時段或取消（不收費）'
      : `您選的 ${slot} 目前沒有師傅排得進去，請改時段或取消（不收費）`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'text', text: fresh ? '有新的時段可以選了' : '請改選時段', weight: 'bold', size: 'lg' },
          {
            type: 'text', wrap: true, size: 'sm',
            text: fresh ? `${slot} 仍然沒有師傅，但其他時段有師傅可以接了。` : `您選的 ${slot} 目前沒有師傅排得進去。`,
          },
          { type: 'text', text: '請改選其他時段，或取消預約（不收任何費用）。', wrap: true, size: 'sm' },
          {
            type: 'text', size: 'xs', color: '#888888', wrap: true, margin: 'md',
            text: '若在原時段開始前沒有回覆，系統會自動取消並解除預授權。',
          },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{
          type: 'button', style: 'primary', color: '#06C755',
          action: { type: 'uri', label: '改時段或取消', uri: liffLink( `/orders/${orderId}/reschedule` )},
        }],
      },
    },
  };
}

// 改時段也沒有師傅能接：平台協助安排中，到期自動取消
function noMasterFlex( orderId: string, until: string ): LineMessage {
  return {
    type: 'flex',
    altText: '目前沒有師傅能接您的預約，平台正在協助安排',
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'text', text: '平台正在協助安排', weight: 'bold', size: 'lg' },
          { type: 'text', text: '這一區目前沒有師傅能接這類工作，改時段也還沒有空檔。', wrap: true, size: 'sm' },
          { type: 'text', text: '有師傅能接時，會再用 LINE 通知您。', wrap: true, size: 'sm' },
          {
            type: 'text', size: 'xs', color: '#888888', wrap: true, margin: 'md',
            text: `${deadlineText( until )} 前仍無法安排，系統會自動取消並解除預授權，不收任何費用。您也可以現在取消。`,
          },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{
          type: 'button', style: 'secondary',
          action: { type: 'uri', label: '查看或取消', uri: liffLink( `/orders/${orderId}/reschedule` )},
        }],
      },
    },
  };
}

function acceptedText( o: TrialOrder ) {
  return `已有師傅接下您的預約：${slotText( o.slot_start, o.slot_end )}。\n` +
    '師傅會在這個時段內抵達，確切抵達時間會在預約日前一晚 21:00 後通知您。';
}

