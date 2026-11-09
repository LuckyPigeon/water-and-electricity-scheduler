// =====================================================================
// Edge Function: dispatch（W3 派單、W4 前一晚排程與完工）
// 狀態流轉都在資料庫函式（007_dispatch.sql、011_route_and_finish.sql）；這裡負責呼叫 ORS、發 LINE 推播。
// 接單試排與前一晚排程共用 buildOrsProblem／orsSolve（同一套 ORS 組法）。
//
// 請求（POST JSON）
//   { action: "kick", order_id }                      案主送出預約或改時段後：派給下一位師傅
//   { action: "respond", order_id, decision: "accept", duration, note }
//                                                     師傅接單：ORS 試排，排得進才算接單成功
//   { action: "respond", order_id, decision: "decline", scope: "slot" | "order" }
//                                                     師傅拒絕（這個時段不行／不接這張單）→ 改派下一位
//   { action: "unable", order_id, reason }            師傅「無法前往」：通知案主選擇與管理者
//   { action: "unable_choice", order_id, event_id }   案主 SQL 選擇成功後通知管理者；前端另呼叫 kick 派單
//   { action: "start", order_id }                     師傅開始施工（只能預約當天；管理者測試帳號可提前）
//   { action: "complete", order_id, amount?, estimate_only? }
//                                                     師傅完工：解除預授權、收媒合完成費 $0、推播案主（按鈕「評價師傅」）
//   { action: "cancel", order_id, reason, expected_fee }
//                                                     案主取消：師傅已接單且過了前一晚 21:00 收 $300，其他免費
//   { action: "report", order_id, type, description, media_paths? }
//                                                     回報問題（案主、師傅；L2 第三包）：寫入 disputes、推播管理者
//   { action: "schedule", date }                      管理者：重跑某天的排程（A-04）
//   { action: "ors_selftest" }                        管理者：測 ORS 是否接受 speed_factor／自訂矩陣
//   { action: "ors_stress", masters?, orders? }       管理者：排程壓力測試（產生模擬訂單，ORS 排程後檢查）
//   { action: "tick" }                                pg_cron 每 5 分鐘（header x-cron-secret）：
//                                                     21:00 截止、逾時改派、自動撤單、
//                                                     21:00 截止後排隔天路線並推播師傅與案主
//
// 派不出去時（dispatch_next 回 no_candidate）
//   改時段還有空檔 → 推播案主「請改選時段」
//   改時段也沒有師傅能接（cancelled = true，資料庫已立即取消並解除預授權）→ 推播案主「已為您取消，不收任何費用」、
//   通知管理者（只是告知，不用處理；012，10/19 決定）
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
//   LIFF_URL                   推播按鈕開啟的 LIFF 網址（https://liff.line.me/{LIFF_ID}）
//                              正式、開發兩個 Supabase 專案各設自己環境的 LIFF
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
      case 'unable_choice':
        return json( await notifyUnableChoice( user, uuid( body.order_id ), body.event_id ));
      case 'start':
        return json( await startWork( user, uuid( body.order_id )));
      case 'complete':
        return json( await completeWork( user, uuid( body.order_id ), body.amount, body.estimate_only === true ));
      case 'cancel':
        return json( await cancelOrder( user, uuid( body.order_id ), body ));
      case 'report':
        return json( await reportIssue( user, uuid( body.order_id ), body ));
      case 'schedule':
        adminOnly( user );
        return json( await scheduleDate( String( body.date ?? '' )));
      case 'ors_selftest':
        adminOnly( user );
        return json( await orsSelftest());
      case 'ors_stress':
        adminOnly( user );
        return json( await orsStress( Number( body.masters ?? 3 ), Number( body.orders ?? 6 )));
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

function adminOnly( user: Me ) {
  if ( user.role !== 'admin' ) {
    throw new HttpError( 403, 'admin_only' );
  }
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
  cancelled?: boolean; // true = 改時段也沒有師傅能接，資料庫已立即取消並解除預授權（012）
  admin_line_user_ids?: string[];
}

async function dispatchOrder( orderId: string ) {
  const r = await rpc<DispatchResult>( 'dispatch_next', { p_order_id: orderId });
  if ( r.outcome === 'offered' && r.master_line_user_id ) {
    await push( r.master_line_user_id, [ offerFlex( orderId, r )]);
  } else if ( r.outcome === 'no_candidate' ) {
    await notifyNoCandidate( orderId, r );
  }
  return { order_id: orderId, outcome: r.outcome, reason: r.reason, cancelled: Boolean( r.cancelled )};
}

// 派不出去：改時段還有空檔 → 請案主改時段；改時段也沒人能接 → 已立即取消，告知案主與管理者
async function notifyNoCandidate( orderId: string, r: DispatchResult ) {
  if ( !r.cancelled ) {
    await push( r.customer_line_user_id ?? '', [ rescheduleFlex( orderId, r.slot_start!, r.slot_end! )]);
    return;
  }
  await push( r.customer_line_user_id ?? '', [ noMasterCancelledFlex( orderId, r.slot_start!, r.slot_end! )]);
  const why = r.reason === 'cutoff'
    ? '21:00 派單截止前沒有師傅接'
    : '這個時段沒有師傅能接（拒絕、逾時或排不進）';
  const msg = noMasterAdminFlex( orderId, r.category ?? '', r.district ?? '', r.slot_start!, r.slot_end!, why );
  for ( const id of r.admin_line_user_ids ?? []) {
    await push( id, [ msg ]);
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
  // 補充說明（可寫要問案主的問題）限 100 字，隨「已接單」推播送出；接單後不能修改
  const note = typeof body.note === 'string' ? body.note.trim().slice( 0, 100 ) || null : null;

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
      await push( r.customer_line_user_id, [ acceptedMessage( orderId, payload.order, note )]);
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
// 無法前往：SQL 負責狀態，這裡負責通知
// ---------------------------------------------------------------------
interface UnableNotice {
  outcome: string;
  event_id: number;
  order_id: string;
  source: 'master' | 'unschedulable';
  reason: string;
  master_name?: string | null;
  deadline: string;
  created_at?: string;
  deadline_passed: boolean;
  slot_start: string;
  slot_end: string;
  new_slot_start?: string;
  new_slot_end?: string;
  choice?: 'withdraw' | 'rematch' | 'expired' | 'reauth_failed' | null;
  customer_line_user_id?: string;
  admin_line_user_ids?: string[];
}

async function withUnableCreatedAt( r: UnableNotice ): Promise<UnableNotice> {
  if ( r.created_at ) {
    return r;
  }
  const { data, error } = await db.from( 'master_unable_events' ).select( 'created_at' )
    .eq( 'id', r.event_id ).single();
  if ( error || !data ) {
    throw new Error( `master_unable_events: ${error?.message ?? 'event not found'}` );
  }
  return { ...r, created_at: data.created_at };
}

function unableCreatedAfterDeadline( r: UnableNotice ) {
  return Date.parse( r.created_at! ) >= Date.parse( r.deadline );
}

async function notifyUnable( r: UnableNotice ) {
  r = await withUnableCreatedAt( r );
  if ( !unableCreatedAfterDeadline( r ) && !r.deadline_passed && Date.now() < Date.parse( r.deadline )) {
    await push( r.customer_line_user_id ?? '', [ masterUnableCustomerFlex( r )]);
  }
  for ( const id of r.admin_line_user_ids ?? []) {
    await push( id, [ masterUnableAdminFlex( r )]);
  }
}

async function unable( user: Me, orderId: string, reason: string ) {
  const r = await rpc<UnableNotice>( 'master_unable', {
    p_order_id: orderId, p_master: user.id, p_reason: reason,
  });
  if ( r.outcome === 'recorded' ) {
    await notifyUnable( r );
  }
  return { outcome: r.outcome };
}

// 前端先呼叫 SQL，再帶回 event_id；不採信前端傳入的選擇或時段。
async function notifyUnableChoice( user: Me, orderId: string, eventId: unknown ) {
  if ( !Number.isSafeInteger( eventId ) || Number( eventId ) <= 0 ) {
    throw new HttpError( 400, 'bad_event_id' );
  }
  const { data: o, error: orderError } = await db.from( 'orders' )
    .select( 'customer_id, slot_start, slot_end' ).eq( 'id', orderId ).maybeSingle();
  if ( orderError ) {
    throw new Error( orderError.message );
  }
  if ( !o || o.customer_id !== user.id ) {
    throw new HttpError( 403, 'not_your_order' );
  }
  const { data: e, error } = await db.from( 'master_unable_events' ).select( '*' )
    .eq( 'order_id', orderId ).eq( 'id', eventId ).maybeSingle();
  if ( error ) {
    throw new Error( error.message );
  }
  if ( !e || ![ 'withdraw', 'rematch', 'reauth_failed' ].includes( e.choice )) {
    throw new HttpError( 400, 'unable_choice_not_completed' );
  }
  await notifyUnableResult({ ...o, ...e, event_id: e.id, outcome: e.choice } as UnableNotice );
  return { outcome: e.choice };
}

async function notifyUnableResult( r: UnableNotice ) {
  const claimed = await rpc<boolean>( 'unable_claim_admin_notice', { p_event_id: r.event_id });
  if ( !claimed ) {
    return;
  }
  let ids = r.admin_line_user_ids;
  if ( !ids ) {
    const { data, error } = await db.from( 'users' ).select( 'line_user_id' ).eq( 'role', 'admin' );
    if ( error ) {
      throw new Error( error.message );
    }
    ids = ( data ?? []).map(( u ) => u.line_user_id );
  }
  for ( const id of ids ) {
    await push( id, [ unableResultAdminFlex( r )]);
  }
}

// ---------------------------------------------------------------------
// 開始施工、完工（M-07、C-09）
// ---------------------------------------------------------------------
async function startWork( user: Me, orderId: string ) {
  // 正式使用只能在預約當天按；管理者帳號（測試用）可以提前，方便一次跑完端到端流程
  return rpc<{ outcome: string }>( 'order_start', {
    p_order_id: orderId, p_master: user.id, p_force: user.role === 'admin',
  });
}

// estimateOnly：師傅勾「只估價，未施工」（到場報價、案主不接受）；金流與一般完工相同，推播改用只估價的文字
async function completeWork( user: Me, orderId: string, amountRaw: unknown, estimateOnly: boolean ) {
  let amount: number | null = null;
  if ( amountRaw !== undefined && amountRaw !== null && amountRaw !== '' ) {
    amount = Math.round( Number( amountRaw ));
    if ( !Number.isFinite( amount ) || amount < 0 || amount > 1000000 ) {
      throw new HttpError( 400, 'bad_amount', '實收金額不正確' );
    }
  }
  const r = await rpc<{ outcome: string; customer_line_user_id?: string }>( 'order_complete', {
    p_order_id: orderId, p_master: user.id, p_amount: amount, p_estimate_only: estimateOnly,
  });
  if ( r.outcome === 'completed' && r.customer_line_user_id ) {
    await push( r.customer_line_user_id, [ estimateOnly ? estimateOnlyFlex( orderId ) : completedFlex( orderId )]);
  }
  return { outcome: r.outcome };
}

// ---------------------------------------------------------------------
// 案主取消（C-08）：expected_fee 是取消頁顯示的金額，與伺服器現在算的不同就不取消（fee_changed）
// ---------------------------------------------------------------------
interface CancelResult {
  outcome: 'cancelled' | 'already' | 'not_allowed' | 'not_found' | 'fee_changed';
  fee?: number;
  event_id?: number;
  master_line_user_id?: string | null;
  slot_start?: string;
  slot_end?: string;
  category?: string;
  district?: string;
}

async function cancelOrder( user: Me, orderId: string, body: Record<string, unknown> ) {
  const reason = String( body.reason ?? '' ).trim().slice( 0, 200 );
  if ( !reason ) {
    throw new HttpError( 400, 'bad_reason', '請選擇取消原因' );
  }
  const expected = Number( body.expected_fee );
  if ( !Number.isFinite( expected )) {
    throw new HttpError( 400, 'bad_expected_fee' );
  }
  const r = await rpc<CancelResult>( 'order_cancel_by_customer', {
    p_order_id: orderId, p_customer: user.id, p_reason: reason, p_expected_fee: expected,
  });
  if ( r.outcome === 'cancelled' && r.event_id ) {
    await notifyUnableChoice( user, orderId, r.event_id );
  }
  if ( r.outcome === 'cancelled' && r.master_line_user_id ) {
    await push( r.master_line_user_id, [ cancelledToMasterFlex( r )]);
  }
  return { outcome: r.outcome, fee: r.fee ?? 0 };
}

// ---------------------------------------------------------------------
// 回報問題（C-13、M-11）：資料庫檢查期限、分類、字數與照片，寫入 disputes 後推播管理者（不通知對方，回應頁屬 Patch 2）
// ---------------------------------------------------------------------
interface DisputeResult {
  outcome: 'created' | 'not_allowed';
  role?: 'customer' | 'master';
  type_label?: string;
  category?: string;
  district?: string;
  slot_start?: string;
  slot_end?: string;
  admin_line_user_ids?: string[];
}

async function reportIssue( user: Me, orderId: string, body: Record<string, unknown> ) {
  const paths = Array.isArray( body.media_paths ) ? body.media_paths.map( String ) : [];
  const { data, error } = await db.rpc( 'dispute_create', {
    p_order_id: orderId, p_reporter: user.id, p_type: String( body.type ?? '' ),
    p_description: String( body.description ?? '' ), p_media_paths: paths,
  });
  if ( error ) {
    // check_violation：分類沒選、說明空白或太長、照片太多（訊息是給使用者看的中文）
    if ( error.code === '23514' ) {
      throw new HttpError( 400, 'bad_report', error.message );
    }
    throw new Error( `dispute_create: ${error.message}` );
  }
  const r = data as DisputeResult;
  if ( r.outcome === 'created' ) {
    const msg = disputeAdminFlex( orderId, r );
    for ( const id of r.admin_line_user_ids ?? []) {
      await push( id, [ msg ]);
    }
  }
  return { outcome: r.outcome };
}

// ---------------------------------------------------------------------
// 前一晚排程（M-05、C-07）
//   排完寫回 daily_routes → 推播師傅「明日路線已排好」、推播案主預計抵達時間（新的或有變才推）、
//   排不進的單通知案主選擇與管理者
// ---------------------------------------------------------------------
interface RouteSaveResult {
  stops: number;
  notify: { order_id: string; eta: string; slot_start: string; slot_end: string; changed: boolean;
    has_slot_note?: boolean; customer_line_user_id: string }[];
  failed: { order_id: string; note: string; slot_start: string; slot_end: string; address: string;
    category: string; unable: UnableNotice | null }[];
  admin_line_user_ids: string[];
}

async function scheduleMaster( masterId: string, date: string ) {
  const p = await rpc<RoutePayload & { master_line_user_id: string }>( 'route_payload', {
    p_master: masterId, p_date: date,
  });
  if ( !p.orders.length ) {
    return { master_id: masterId, date, outcome: 'no_orders' };
  }
  const sol = await orsSolve( p, ORS_TRAVEL_MODE );
  const at = ( sec: number ) => new Date( dayStartMs( date ) + sec * 1000 ).toISOString();
  const byId = new Map( p.orders.map(( o ) => [ o.id, o ]));

  // 訂單與私人行程依時間排在一起（私人行程只佔用時段，不排順序、不導航）
  const timeOf = ( st: Record<string, unknown> ) => Date.parse(( st.eta ?? st.start ) as string );
  const stops: Record<string, unknown>[] = [
    ...sol.stops.map(( s ) => ({
      type: 'order', order_id: s.order_id, eta: at( s.eta_sec ), arrival: at( s.arrival_sec ),
      service_min: s.service_min, lat: byId.get( s.order_id )?.lat, lng: byId.get( s.order_id )?.lng,
    })),
    ...p.personal.map(( j ) => ({
      type: 'personal', job_id: j.id, start: j.start, end: j.end, note: j.note ?? null,
    })),
  ].sort(( a, b ) => timeOf( a ) - timeOf( b ));

  const saved = await rpc<RouteSaveResult>( 'route_save', {
    p_master: masterId, p_date: date, p_stops: stops,
    p_failed: sol.unassigned.map(( id ) => ({ order_id: id, note: 'ORS 排不進案主時段' })),
    p_depart_at: sol.depart_sec === null ? null : at( sol.depart_sec ),
    p_total_drive_min: sol.drive_min,
  });

  // 師傅
  if ( p.master_line_user_id ) {
    await push( p.master_line_user_id, [ routeFlex( date, stops, byId, sol.depart_sec, saved.failed.length )]);
    await rpc( 'route_mark_notified', { p_master: masterId, p_date: date });
  }
  // 案主：抵達時間是新的或有變才推
  for ( const n of saved.notify ) {
    await push( n.customer_line_user_id, [
      etaFlex( n.order_id, n.eta, n.slot_start, n.slot_end, n.changed, n.has_slot_note ),
    ]);
  }
  // SQL 017 在同一交易建立事件，直接使用回傳的通知資料。
  for ( const f of saved.failed ) {
    if ( !f.unable ) {
      console.warn( 'route_save missing unable notice', { order_id: f.order_id });
      continue;
    }
    await notifyUnable( f.unable );
  }
  return {
    master_id: masterId, date, outcome: 'scheduled', stops: saved.stops,
    failed: saved.failed.length, notified: saved.notify.length, violations: sol.violations,
  };
}

// 管理者手動重跑某天（A-04）：有已接或已排程單的師傅全部重排；只對抵達時間有變的案主重新推播
async function scheduleDate( date: string ) {
  if ( !/^\d{4}-\d{2}-\d{2}$/.test( date )) {
    throw new HttpError( 400, 'bad_date' );
  }
  const masters = await rpc<string[]>( 'route_masters', { p_date: date });
  const results = [];
  for ( const m of masters ) {
    try {
      results.push( await scheduleMaster( m, date ));
    } catch ( e ) {
      results.push({ master_id: m, date, outcome: 'error', error: String( e )});
    }
  }
  return { date, results };
}

// ---------------------------------------------------------------------
// tick（pg_cron 每 5 分鐘）
// ---------------------------------------------------------------------
async function tick() {
  const result: Record<string, unknown> = {};

  // 1. 21:00 派單截止：隔天還沒有人接 → 推播案主改時段或撤單（改時段也沒人能接 → 已立即取消，告知案主與管理者）
  const cut = await rpc<{ order_id: string; info: DispatchResult }[]>( 'dispatch_cutoff_sweep', {});
  for ( const c of cut ) {
    await notifyNoCandidate( c.order_id, c.info );
  }
  result.cutoff = cut.length;

  // 2. 逾時改派、待派單補派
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

  // 3. 自動撤單：請案主改時段後一直沒回應 → 原時段開始前
  const cancelled = await rpc<{ order_id: string; customer_line_user_id: string }[]>( 'auto_cancel_unanswered', {});
  for ( const c of cancelled ) {
    await push( c.customer_line_user_id, [{
      type: 'text',
      text: '您的預約因為沒有師傅排得進、且在時段開始前沒有收到您的回覆，系統已自動取消，不收任何費用，預授權已解除' +
        '（額度釋放時間依發卡銀行而定）。',
    }]);
  }
  result.auto_cancelled = cancelled.length;

  const unableExpired = await rpc<{ customer_line_user_id: string; info: UnableNotice }[]>( 'unable_expire', {});
  for ( const e of unableExpired ) {
    const info = await withUnableCreatedAt( e.info );
    await push( e.customer_line_user_id, [ unableExpiredFlex( info )]);
    await notifyUnableResult( info );
  }
  result.unable_expired = unableExpired.length;

  // 4. 前一晚排程：21:00 截止後，隔天（或今天還沒排到的）已接單 → ORS 排程、推播師傅與案主
  //    ORS 失敗不寫入，下一輪 tick 自動重試；排不進的單交由案主選擇，不自動重試
  const targets = await rpc<{ master_id: string; route_date: string }[]>( 'route_targets', {});
  const routed = [];
  for ( const t of targets ) {
    try {
      routed.push( await scheduleMaster( t.master_id, t.route_date ));
    } catch ( e ) {
      routed.push({ master_id: t.master_id, date: t.route_date, outcome: 'error', error: String( e )});
    }
  }
  result.routed = routed;
  return result;
}

// =====================================================================
// ORS：接單試排與前一晚排程共用（buildOrsProblem → orsSolve）
//   - 時間一律用「當天台北 00:00 起算的秒數」
//   - 緩衝放進最佳化本身：施工邊界時間 → job.service；每站 10 分 → job.setup；
//     行車 ×1.3 → vehicle.speed_factor = 1/1.3（或 matrix 模式：自取車程 ×1.3 後傳入）
//   - 案主時段 → job.time_windows（硬性限制，排不進就是 unassigned）
//   - 私人行程 → vehicle.breaks（固定時間）；沒有地點者開始提前 30 分、service 加 60 分
//   - 抵達時間（eta）＝ ORS 的 arrival ＋ waiting_time（早到等開門時以時段開始為準），
//     一定落在案主時段內；萬一不在（不應發生）就當作排不進
// =====================================================================
type TravelMode = 'speed_factor' | 'matrix';

interface RouteOrder {
  id: string;
  lat: number;
  lng: number;
  duration: number;
  slot_start: string;
  slot_end: string;
  category?: string;
  district?: string;
  slot_note?: string | null;
  customer_note?: string | null; // 前一晚 21:00 前填的補充資訊（附在明日路線推播）
}
interface PersonalJob {
  id: number;
  start: string;
  end: string;
  has_location: boolean;
  note?: string | null;
}
interface RoutePayload {
  date: string;
  start: { lat: number; lng: number };
  stop_buffer_min: number;
  no_location_buffer_min: number;
  orders: RouteOrder[];
  personal: PersonalJob[];
}
// 接單試排：這張單＋他那天已接的單
interface TrialPayload extends Omit<RoutePayload, 'orders'> {
  order: RouteOrder;
  others: RouteOrder[];
  estimate: { ok: boolean };
  default_duration: number | null;
}
type TrialOrder = RouteOrder;

interface SolvedStop {
  order_id: string;
  arrival_sec: number;
  eta_sec: number;
  service_min: number;
}
interface Solution {
  ok: boolean;
  unassigned: string[]; // 訂單 id
  stops: SolvedStop[]; // 依路線順序
  depart_sec: number | null; // 建議出發時間
  drive_min: number;
  violations: string[]; // 檢查結果（正常應為空）
}
interface TrialResult {
  ok: boolean;
  unassigned: string[];
  tentative: { order_id: string; arrival: string }[]; // 暫定抵達時間 HH:MM
}

const DRIVE_FACTOR = 1.3;
const ROUTE_EARLIEST_SEC = 7 * 3600; // 最早出發 07:00
const boundaryMin = ( d: number ) => Math.max( Math.ceil( d * 1.2 ), d + 15 );

function dayStartMs( date: string ): number {
  return Date.parse( `${date}T00:00:00+08:00` );
}
const secOfDay = ( date: string, iso: string ) => Math.round(( Date.parse( iso ) - dayStartMs( date )) / 1000 );
const hhmmOfSec = ( s: number ) =>
  `${String( Math.floor( s / 3600 )).padStart( 2, '0' )}:${String( Math.floor(( s % 3600 ) / 60 )).padStart( 2, '0' )}`;

export function buildOrsProblem( p: RoutePayload, mode: TravelMode ) {
  const orders = p.orders;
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
    time_window: [ ROUTE_EARLIEST_SEC, daySec - 1 ],
    ...( breaks.length ? { breaks } : {}),
    ...( mode === 'speed_factor' ? { speed_factor: Math.round(( 1 / DRIVE_FACTOR ) * 100 ) / 100 } : {}),
  };

  return { problem: { jobs, vehicles: [ vehicle ]}, orders, locations, breaks };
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

interface OrsStep {
  type: string;
  id?: number;
  arrival: number;
  setup?: number;
  service?: number;
  waiting_time?: number;
  duration?: number; // 到這一步為止的累計行車秒數
}

// 每站在時段內盡量早到（11/5 定案）：VROOM 會延後出發、讓整條路線不空等，
// 結果上午單被推到時段尾端（例：下午單 13:00，上午單 11:47 才到）。
// 這裡沿用 VROOM 的順序與行車時間，從最早可行的出發時間往前推：
//   第一站以時段開始（或私人行程開始）為目標抵達，之後每站做完就出發，早到就等到時段開始；
//   空檔留在站與站之間。往前推只會讓每一步更早或相同，任何一步比 VROOM 晚或超出時段就整個沿用 VROOM 的時間。
export function retimeEarliest(
  steps: OrsStep[],
  jobs: { time_windows: number[][]}[],
  breaks: { time_windows: number[][]}[],
  dayStartSec: number,
): OrsStep[] {
  const work = steps.filter(( s ) => s.type === 'job' || s.type === 'break' );
  const start = steps.find(( s ) => s.type === 'start' );
  // 沒有累計行車時間就算不出車程，不能往前推（否則會排出開不到的時間）
  if ( !start || !work.length || steps.some(( s ) => typeof s.duration !== 'number' ||
    ( s.type !== 'start' && s.type !== 'end' && s.type !== 'job' && s.type !== 'break' ))) {
    return steps;
  }
  const lowerBound = ( s: OrsStep ) => ( s.type === 'job' ? byStepId( jobs, s.id ) : byStepId( breaks, s.id ))
    ?.time_windows[ 0 ]?.[ 0 ];
  const leg = ( i: number ) => ( steps[ i ].duration ?? 0 ) - ( steps[ i - 1 ]?.duration ?? 0 );
  const firstIdx = steps.indexOf( work[ 0 ]);
  const firstLb = lowerBound( work[ 0 ]);
  if ( firstLb === undefined ) {
    return steps;
  }
  const depart = Math.max( dayStartSec, firstLb - leg( firstIdx ));
  const out: OrsStep[] = [];
  let t = depart;
  for ( let i = 0; i < steps.length; i++ ) {
    const s = steps[ i ];
    if ( s.type === 'start' ) {
      out.push({ ...s, arrival: depart, waiting_time: 0 });
      continue;
    }
    const arrive = t + leg( i );
    if ( s.type === 'end' ) {
      out.push({ ...s, arrival: arrive, waiting_time: 0 });
      continue;
    }
    const lb = lowerBound( s );
    const tw = s.type === 'job' ? byStepId( jobs, s.id )?.time_windows[ 0 ] : undefined;
    const begin = Math.max( arrive, lb ?? arrive );
    const oldBegin = s.arrival + ( s.waiting_time ?? 0 );
    if ( lb === undefined || begin > oldBegin + 1 || ( tw && begin > tw[ 1 ])) {
      console.warn( 'retimeEarliest: 往前推的結果比 VROOM 晚或超出時段，沿用 VROOM 時間' );
      return steps;
    }
    out.push({ ...s, arrival: arrive, waiting_time: begin - arrive });
    t = begin + ( s.setup ?? 0 ) + ( s.service ?? 0 );
  }
  return out;
}

async function orsSolve( p: RoutePayload, mode: TravelMode ): Promise<Solution> {
  const { problem, orders, locations, breaks } = buildOrsProblem( p, mode );
  if ( mode === 'matrix' ) {
    const m = await orsFetch( '/v2/matrix/driving-car', { locations, metrics: [ 'duration' ]});
    const durations = ( m.durations as number[][]).map(( row ) => row.map(( d ) => Math.round( d * DRIVE_FACTOR )));
    ( problem as Record<string, unknown> ).matrices = { 'driving-car': { durations }};
  }
  const r = await orsFetch( '/optimization', problem );
  const route = r.routes?.[ 0 ];
  const steps = retimeEarliest(( route?.steps ?? []) as OrsStep[], problem.jobs, breaks, ROUTE_EARLIEST_SEC );
  const unassigned = new Set((( r.unassigned ?? []) as { id: number }[])
    .map(( u ) => orders[ u.id - 1 ]?.id )
    .filter( Boolean ));

  const violations = checkSteps( steps, problem.jobs, breaks, orders );
  const stops: SolvedStop[] = [];
  for ( const s of steps ) {
    if ( s.type !== 'job' ) {
      continue;
    }
    const o = orders[( s.id ?? 0 ) - 1 ];
    if ( !o ) {
      continue;
    }
    const [ tw0, tw1 ] = problem.jobs[( s.id ?? 0 ) - 1 ].time_windows[ 0 ];
    const eta = Math.max( s.arrival + ( s.waiting_time ?? 0 ), tw0 );
    if ( eta > tw1 ) {
      unassigned.add( o.id ); // 不應發生：抵達時間超出時段就當作排不進，絕不排在時段外
      continue;
    }
    stops.push({ order_id: o.id, arrival_sec: s.arrival, eta_sec: eta, service_min: boundaryMin( o.duration )});
  }
  const start = steps.find(( s ) => s.type === 'start' );
  return {
    ok: unassigned.size === 0 && Boolean( route ),
    unassigned: [ ...unassigned ],
    stops,
    depart_sec: start ? start.arrival : null,
    drive_min: Math.round(( route?.duration ?? 0 ) / 60 ),
    violations,
  };
}

// ORS step 的 id 從 1 起算；沒有 id 就回 undefined，不靠 arr[ -1 ] 剛好是 undefined
function byStepId<T>( arr: T[], id: number | undefined ): T | undefined {
  return id !== undefined ? arr[ id - 1 ] : undefined;
}

// 檢查 ORS 回傳的路線：每站在前一站結束後才到、施工開始在時段內、私人行程照固定時間
function checkSteps(
  steps: OrsStep[],
  jobs: { time_windows: number[][]}[],
  breaks: { time_windows: number[][]; service: number }[],
  orders: RouteOrder[],
): string[] {
  const out: string[] = [];
  let free = -Infinity;
  for ( const s of steps ) {
    if ( s.type === 'start' ) {
      free = s.arrival;
      continue;
    }
    if ( s.type !== 'job' && s.type !== 'break' ) {
      continue;
    }
    const begin = s.arrival + ( s.waiting_time ?? 0 );
    const label = s.type === 'job' ? `訂單 ${byStepId( orders, s.id )?.id.slice( 0, 8 )}` : `私人行程 ${s.id}`;
    if ( s.arrival < free - 1 ) {
      out.push( `${label} 在前一站結束前就抵達（${hhmmOfSec( s.arrival )} < ${hhmmOfSec( free )}）` );
    }
    if ( s.type === 'job' ) {
      const tw = byStepId( jobs, s.id )?.time_windows[ 0 ];
      if ( !tw ) {
        // 找不到對應的 job 是資料對不上，不要當成「不在時段 00:00–00:00」
        out.push( `${label} 找不到對應的時段（step id=${s.id}）` );
      } else {
        const [ tw0, tw1 ] = tw;
        // VROOM 的時段限制套在開始施工時間；setup 算在前或後都接受（容許 1 分鐘誤差）
        const okAt = ( t: number ) => t >= tw0 - 60 && t <= tw1 + 60;
        if ( !okAt( begin ) && !okAt( begin + ( s.setup ?? 0 ))) {
          out.push( `${label} 開始時間 ${hhmmOfSec( begin )} 不在時段 ${hhmmOfSec( tw0 )}–${hhmmOfSec( tw1 )}` );
        }
      }
    } else {
      const want = byStepId( breaks, s.id )?.time_windows[ 0 ]?.[ 0 ];
      if ( want !== undefined && Math.abs( begin - want ) > 60 ) {
        out.push( `${label} 開始時間 ${hhmmOfSec( begin )} 不是 ${hhmmOfSec( want )}` );
      }
    }
    free = begin + ( s.setup ?? 0 ) + ( s.service ?? 0 );
  }
  return out;
}

// 接單試排：把這張單加進他那天已接的單一起排一次
async function orsTrial( p: TrialPayload, mode: TravelMode ): Promise<TrialResult> {
  const sol = await orsSolve({ ...p, orders: [ ...p.others, p.order ]}, mode );
  return {
    ok: sol.ok,
    unassigned: sol.unassigned,
    tentative: sol.stops.map(( s ) => ({ order_id: s.order_id, arrival: hhmmOfSec( s.eta_sec )})),
  };
}

// 管理者測試：ORS 公開 API 接不接受 speed_factor／setup／自訂矩陣（計劃第六章 W3 待實測）
async function orsSelftest() {
  const today = taipeiDate( 0 );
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

// 台北日期（YYYY-MM-DD），offsetDays：0 今天、1 明天
function taipeiDate( offsetDays: number ): string {
  return new Intl.DateTimeFormat( 'en-CA', { timeZone: 'Asia/Taipei' })
    .format( new Date( Date.now() + offsetDays * 86400_000 ));
}

// ---------------------------------------------------------------------
// 排程壓力測試（S-03）：產生模擬師傅與訂單（台中市區 8 區範圍、明天、上午／下午／晚上隨機），
// 用前一晚排程同一套組法排程，檢查：抵達時間都在時段內、每站不重疊、私人行程照固定時間。
// 不寫入資料庫、不推播。每位模擬師傅呼叫一次 ORS（每天額度有限，一次最多 5 位）。
// 排不進（unassigned）是正常結果（單太多時段塞不下），只要沒有排在時段外就算通過。
// ---------------------------------------------------------------------
async function orsStress( mastersRaw: number, ordersRaw: number ) {
  const nMasters = Math.min( 5, Math.max( 1, Math.round( mastersRaw ) || 3 ));
  const nOrders = Math.min( 10, Math.max( 2, Math.round( ordersRaw ) || 6 ));
  const date = taipeiDate( 1 );
  const at = ( h: string ) => `${date}T${h}:00+08:00`;
  const slots = [[ '09:00', '12:00' ], [ '13:00', '17:00' ], [ '18:00', '21:00' ]];
  const durations = [ 30, 30, 45, 45, 60 ];
  const rnd = ( a: number, b: number ) => a + Math.random() * ( b - a );
  // 台中市區大致範圍（中、東、南、西、北、西屯、南屯、北屯）
  const point = () => ({ lat: rnd( 24.11, 24.20 ), lng: rnd( 120.61, 120.72 )});

  const masters = [];
  let violations = 0;
  for ( let m = 0; m < nMasters; m++ ) {
    const orders: RouteOrder[] = Array.from({ length: nOrders }, ( _, i ) => {
      const [ s, e ] = slots[ Math.floor( Math.random() * slots.length )];
      return {
        id: `m${m + 1}-o${i + 1}`, ...point(), duration: durations[ Math.floor( Math.random() * durations.length )],
        slot_start: at( s ), slot_end: at( e ),
      };
    });
    const personal: PersonalJob[] = Math.random() < 0.5
      ? [{ id: 1, start: at( '12:00' ), end: at( '13:00' ), has_location: false, note: '午休（模擬）' }]
      : [];
    const p: RoutePayload = { date, start: point(), stop_buffer_min: 10, no_location_buffer_min: 30, orders, personal };
    try {
      const sol = await orsSolve( p, ORS_TRAVEL_MODE );
      const byId = new Map( orders.map(( o ) => [ o.id, o ]));
      // 再檢查一次抵達時間都在各自時段內、順序上時間不倒退
      const extra: string[] = [];
      let prev = -1;
      for ( const s of sol.stops ) {
        const o = byId.get( s.order_id )!;
        if ( s.eta_sec < secOfDay( date, o.slot_start ) || s.eta_sec > secOfDay( date, o.slot_end )) {
          extra.push( `${o.id} 抵達 ${hhmmOfSec( s.eta_sec )} 不在時段內` );
        }
        if ( s.eta_sec < prev ) {
          extra.push( `${o.id} 抵達時間比前一站早` );
        }
        prev = s.eta_sec;
      }
      const v = [ ...sol.violations, ...extra ];
      violations += v.length;
      masters.push({
        master: m + 1,
        personal: personal.length > 0,
        assigned: sol.stops.length,
        unassigned: sol.unassigned.length,
        depart: sol.depart_sec === null ? null : hhmmOfSec( sol.depart_sec ),
        drive_min: sol.drive_min,
        stops: sol.stops.map(( s ) => {
          const o = byId.get( s.order_id )!;
          return `${hhmmOfSec( s.eta_sec )}（${o.slot_start.slice( 11, 16 )}–${o.slot_end.slice( 11, 16 )}，施工 ${o.duration} 分）`;
        }),
        violations: v,
      });
    } catch ( e ) {
      masters.push({ master: m + 1, error: String( e )});
    }
  }
  const errors = masters.filter(( m ) => 'error' in m ).length;
  return {
    ok: violations === 0 && errors === 0,
    date, masters_count: nMasters, orders_per_master: nOrders, violations, errors, mode: ORS_TRAVEL_MODE, masters,
  };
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
  return { y, m, d: dd, wd: WEEKDAYS[ new Date( Date.UTC( y, m - 1, dd )).getUTCDay()], t };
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


// ---------------------------------------------------------------------
// 推播卡片：跟「新派單」同一個樣式（10/30）
//   狀態（xl 粗體、顏色）→ 重點（lg 粗體）→ 說明（sm）→ 灰色小字備註（xs）→ 綠色按鈕
// ---------------------------------------------------------------------
const GREEN = '#06C755';
const ORANGE = '#E8890C'; // 需要案主處理
const RED = '#D93025'; // 已取消
const GRAY = '#888888';

type CardLine = string | { text: string; sub?: boolean };

interface Card {
  alt: string;
  kicker: string; // 狀態：新派單、已有師傅接單…
  color?: string;
  title?: string; // 重點：時段、預計抵達時間…
  lines?: CardLine[];
  box?: { label: string; text: string; hint?: string }; // 淺綠底框（師傅的補充說明）
  notes?: string[];
  button?: { label: string; path: string; color?: string }; // color 預設綠色；撤單類用紅色
  secondButton?: { label: string; path: string };
}

function card( c: Card ): LineMessage {
  const body: Record<string, unknown>[] = [
    { type: 'text', text: c.kicker, weight: 'bold', size: 'xl', color: c.color ?? GREEN, wrap: true },
  ];
  if ( c.title ) {
    body.push({ type: 'text', text: c.title, weight: 'bold', size: 'lg', wrap: true });
  }
  for ( const l of c.lines ?? []) {
    const x = typeof l === 'string' ? { text: l } : l;
    body.push( x.sub
      ? { type: 'text', text: x.text, size: 'xs', color: GRAY, wrap: true }
      : { type: 'text', text: x.text, size: 'sm', wrap: true });
  }
  if ( c.box ) {
    body.push({
      type: 'box', layout: 'vertical', spacing: 'xs', margin: 'md', paddingAll: '12px',
      backgroundColor: '#EEF9F2', cornerRadius: '8px',
      contents: [
        { type: 'text', text: c.box.label, weight: 'bold', size: 'sm', color: '#047A35' },
        { type: 'text', text: c.box.text, size: 'sm', wrap: true },
        ...( c.box.hint ? [{ type: 'text', text: c.box.hint, size: 'xs', color: GRAY, wrap: true }] : []),
      ],
    });
  }
  for ( const n of c.notes ?? []) {
    body.push({ type: 'text', text: n, size: 'xs', color: GRAY, wrap: true, margin: 'md' });
  }
  return {
    type: 'flex',
    altText: c.alt,
    contents: {
      type: 'bubble',
      body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: body },
      ...( c.button ? {
        footer: {
          type: 'box', layout: 'vertical', spacing: 'sm',
          contents: [{
            type: 'button', style: 'primary', color: c.button.color ?? GREEN,
            action: { type: 'uri', label: c.button.label, uri: liffLink( c.button.path )},
          }, ...( c.secondButton ? [{
            type: 'button', style: 'secondary',
            action: { type: 'uri', label: c.secondButton.label, uri: liffLink( c.secondButton.path )},
          }] : [])],
        },
      } : {}),
    },
  };
}

// 所有候選師傅都排不進：請案主改時段或撤單（C-17）
function rescheduleFlex( orderId: string, start: string, end: string ): LineMessage {
  const slot = slotText( start, end );
  return card({
    alt: `您選的 ${slot} 目前沒有師傅排得進去，請改時段或取消（不收費）`,
    kicker: '請改選時段', color: ORANGE, title: slot,
    lines: [ '這個時段目前沒有師傅排得進去。', '請改選其他時段，或取消預約（不收任何費用）。' ],
    notes: [ '若在原時段開始前沒有回覆，系統會自動取消並解除預授權。' ],
    button: { label: '改時段或取消', path: `/orders/${orderId}/reschedule` },
  });
}

// 改時段也沒有師傅能接：已立即取消（012）
function noMasterCancelledFlex( orderId: string, start: string, end: string ): LineMessage {
  return card({
    alt: '目前這一區暫時沒有師傅能接這類工作，已為您取消，不收任何費用',
    kicker: '預約已取消', color: RED, title: slotText( start, end ),
    lines: [ '目前這一區暫時沒有師傅能接這類工作，已為您取消，不收任何費用，預授權已解除。' ],
    notes: [ '預授權額度釋放時間依發卡銀行而定。' ],
    button: { label: '查看預約', path: `/orders/${orderId}` },
  });
}

// 管理者：沒有師傅能接、已自動取消（012）。卡片樣式同案主推播，按鈕到後台「派單狀態」
function noMasterAdminFlex( orderId: string, category: string, district: string, start: string, end: string,
  why: string ): LineMessage {
  const no = orderId.slice( 0, 8 ).toUpperCase();
  return card({
    alt: `沒有師傅能接，已自動取消：訂單 ${no}`,
    kicker: '沒有師傅能接，已自動取消', color: RED, title: slotText( start, end ),
    lines: [
      `訂單 ${no}｜${category}｜${district}`,
      `原因：${why}，預授權期限內改時段也沒有師傅有空檔。`,
    ],
    notes: [ '已取消並解除預授權，也已通知案主（不收費）。' ],
    button: { label: '查看派單狀態', path: '/admin/dispatch' },
  });
}

function unableSlotText( start: string ) {
  const p = taipeiParts( start );
  return `${p.m}/${p.d}（${p.wd}）${SLOT_NAME[ p.t.slice( 0, 2 )] ?? ''}`;
}

function unableDeadlineText( deadline: string ) {
  const p = taipeiParts( deadline );
  return `${p.m}/${p.d}（${p.wd}） ${p.t}`;
}

function masterUnableCustomerFlex( r: UnableNotice ): LineMessage {
  const slot = unableSlotText( r.slot_start );
  const intro = r.source === 'unschedulable' ? '原定師傅無法在您的時段前往，' : '師傅臨時無法前往，';
  return card({
    alt: `師傅無法前往：${slot} 的預約需要您選擇`,
    kicker: '師傅無法前往', color: ORANGE, title: `${slot} 的預約需要您選擇`,
    lines: [ `${intro}請選擇撤單或繼續媒合。繼續媒合施工日可能延到其他天，我們會盡快為您找到師傅。` ],
    notes: [ `撤單不收任何費用。${unableDeadlineText( r.deadline )} 前未選擇，將自動為您撤單並解除預授權。` ],
    button: { label: '撤單', path: `/orders/${r.order_id}/unable/withdraw`, color: RED },
    secondButton: { label: '繼續媒合', path: `/orders/${r.order_id}/unable/rematch` },
  });
}

function unableExpiredFlex( r: UnableNotice ): LineMessage {
  return card({
    alt: `已為您撤單：${unableSlotText( r.slot_start )} 的預約`,
    kicker: '已為您撤單', color: RED, title: `${unableSlotText( r.slot_start )} 的預約`,
    lines: [ unableCreatedAfterDeadline( r )
      ? '師傅臨時無法前往，已為您撤單，不收任何費用。'
      : '您未在預約時段前選擇，已為您撤單，不收任何費用。' ],
    notes: [ '預授權已解除，實際額度釋放時間依各家銀行規定。' ],
    button: { label: '重新預約', path: '/order/new' },
  });
}

function masterUnableAdminFlex( r: UnableNotice ): LineMessage {
  const late = unableCreatedAfterDeadline( r );
  const status = late ? '師傅無法前往' : '已通知案主選擇';
  return card({
    alt: `${status}：${r.master_name ?? '師傅'}無法前往 ${unableSlotText( r.slot_start )}`,
    kicker: status,
    title: `${r.master_name ?? '師傅'}無法前往 ${unableSlotText( r.slot_start )}`,
    lines: [ r.source === 'unschedulable' ? '前一晚排程排不進' : r.reason ],
    notes: [ late ? '已過預約時段，系統將自動撤單'
      : `案主會選擇撤單或繼續媒合，${unableDeadlineText( r.deadline )} 前未選擇自動撤單` ],
    button: { label: '查看派單狀態', path: '/admin/dispatch' },
  });
}

function unableResultAdminFlex( r: UnableNotice ): LineMessage {
  if ( r.choice === 'rematch' ) {
    return card({
      alt: `優先處理：${unableSlotText( r.new_slot_start! )}`,
      kicker: '優先處理', color: ORANGE, title: slotText( r.new_slot_start!, r.new_slot_end! ),
      lines: [ '師傅無法前往後，案主選擇繼續媒合，已回到待派單' ],
      button: { label: '查看派單狀態', path: '/admin/dispatch' },
    });
  }
  const expiredStatus = unableCreatedAfterDeadline( r ) ? '已過預約時段，已自動撤單' : '案主未回覆，已自動撤單';
  const status = r.choice === 'expired' ? expiredStatus
    : r.choice === 'reauth_failed' ? '重新預授權失敗，已撤單' : '案主已選擇撤單';
  return card({
    alt: `${status}：${unableSlotText( r.slot_start )}`,
    kicker: status, title: slotText( r.slot_start, r.slot_end ),
    lines: [ '師傅無法前往，已撤單並解除預授權，不收任何費用。' ],
    notes: [ '不用處理' ],
    button: { label: '查看派單狀態', path: '/admin/dispatch' },
  });
}

// 管理者：有新的回報問題（C-13、M-11）。要管理者處理，用橘色；後台回報列表屬 Patch 2，先到 Supabase 看
function disputeAdminFlex( orderId: string, r: DisputeResult ): LineMessage {
  const no = orderId.slice( 0, 8 ).toUpperCase();
  const who = r.role === 'master' ? '師傅' : '案主';
  return card({
    alt: `有新的回報問題：訂單 ${no}`,
    kicker: '有新的回報問題', color: ORANGE, title: r.type_label ?? '',
    lines: [
      `訂單 ${no}｜${r.category ?? ''}｜${r.district ?? ''}`,
      ...( r.slot_start && r.slot_end ? [ slotText( r.slot_start, r.slot_end )] : []),
      `回報人：${who}`,
    ],
    notes: [ '請在 48 小時內聯繫雙方；詳細內容在 Supabase 的 disputes 資料表（或檢視 dispute_list）。' ],
    button: { label: '開啟後台', path: '/admin' },
  });
}

// 已接單（C-06）；師傅有補充說明（例如要問的問題）時一起送出，請案主在前一晚 21:00 前用補充資訊回覆（C-11、M-04）
function acceptedMessage( orderId: string, o: TrialOrder, note: string | null ): LineMessage {
  const slot = slotText( o.slot_start, o.slot_end );
  return card({
    alt: `已有師傅接下您的預約：${slot}`,
    kicker: '已有師傅接單', title: slot,
    lines: [ '師傅會在這個時段內抵達，確切抵達時間會在預約日前一晚 21:00 後通知您。' ],
    box: note ? {
      label: '師傅的補充說明', text: note,
      hint: '師傅有問題要問您時，請在預約日前一晚 21:00 前到預約內容頁的「補充資訊」回覆，師傅會在明日路線一起看到。',
    } : undefined,
    notes: [ '預約日前一晚 21:00 前取消免費；之後取消會收取 $300 出車費。' ],
    button: { label: note ? '查看預約、回覆師傅' : '查看預約', path: `/orders/${orderId}` },
  });
}

// 案主取消，推播師傅（C-08）
function cancelledToMasterFlex( r: CancelResult ): LineMessage {
  const slot = slotText( r.slot_start!, r.slot_end! );
  const p = taipeiParts( r.slot_start! );
  const date = `${p.y}-${String( p.m ).padStart( 2, '0' )}-${String( p.d ).padStart( 2, '0' )}`;
  return card({
    alt: `案主已取消：${r.category ?? ''}｜${slot}`,
    kicker: '案主已取消', color: RED, title: `${r.category ?? ''}｜${r.district ?? ''}`,
    lines: [ slot, '案主已取消這張單，不用前往。' ],
    notes: r.fee ? [ '已過前一晚 21:00，平台已向案主收取 $300 取消費。' ] : [],
    button: { label: '查看路線', path: `/master/route?date=${date}` },
  });
}

// 「明天 10/17（六）」：今天、明天加上口語說法
function dayText( iso: string ) {
  const p = taipeiParts( iso );
  const d = `${p.m}/${p.d}（${p.wd}）`;
  const ymd = `${p.y}-${String( p.m ).padStart( 2, '0' )}-${String( p.d ).padStart( 2, '0' )}`;
  if ( ymd === taipeiDate( 0 )) {
    return `今天 ${d}`;
  }
  if ( ymd === taipeiDate( 1 )) {
    return `明天 ${d}`;
  }
  return d;
}

// 推播案主預計抵達時間（C-07）：「預計」很重要，時間一定在時段內
function etaFlex( orderId: string, eta: string, start: string, end: string, changed: boolean,
  hasSlotNote = false ): LineMessage {
  const e = taipeiParts( eta );
  const s = taipeiParts( start );
  const en = taipeiParts( end );
  const head = `師傅預計${dayText( eta )} ${e.t} 左右抵達`;
  const guard = `保證在${SLOT_NAME[ s.t.slice( 0, 2 )] ?? ''} ${s.t}–${en.t} 內`;
  return card({
    alt: `${changed ? '抵達時間更新：' : ''}${head}（${guard}）`,
    kicker: changed ? '抵達時間更新' : '明日抵達時間',
    title: `預計 ${e.t} 左右抵達`,
    lines: [
      `${dayText( eta )}，${guard}。`,
      '實際時間可能因前一站施工或路況前後調整，但一定在您選的時段內。',
      // 時段備註只供參考（C-07）：不寫「師傅已看到」，避免聽起來像師傅答應了
      ...( hasSlotNote ? [ '您的備註已提供給師傅參考，抵達時間仍以時段為準。' ] : []),
    ],
    notes: [ '預約日前一晚 21:00 後取消會收取 $300 出車費。' ],
    button: { label: '查看預約', path: `/orders/${orderId}` },
  });
}

// 推播師傅隔天路線（M-05）
function routeFlex( date: string, stops: Record<string, unknown>[], byId: Map<string, RouteOrder>,
  departSec: number | null, failed: number ): LineMessage {
  const lines: CardLine[] = [];
  let n = 0;
  for ( const st of stops ) {
    if ( st.type === 'order' ) {
      const o = byId.get( st.order_id as string );
      n += 1;
      lines.push( `${n}. ${taipeiParts( st.eta as string ).t}　${o?.category ?? ''}｜${o?.district ?? ''}` );
      // 案主前一晚 21:00 前填的補充資訊（C-11）：只附最新一則
      if ( o?.customer_note ) {
        lines.push({ text: `　案主補充：${o.customer_note}`, sub: true });
      }
    } else {
      lines.push({ text: `${taipeiParts( st.start as string ).t}–${taipeiParts( st.end as string ).t}　私人行程`, sub: true });
    }
  }
  const day = dayText( `${date}T12:00:00+08:00` );
  const kicker = day.startsWith( '明天' ) ? '明日路線已排好' : `${day} 路線已更新`;
  return card({
    alt: `${kicker}：共 ${n} 站`,
    kicker,
    title: `${day}共 ${n} 站`,
    lines: [
      ...( departSec === null ? [] : [ `建議 ${hhmmOfSec( departSec )} 出發` ]),
      ...lines,
      ...( failed ? [ `另有 ${failed} 張單排不進路線，平台會聯絡你處理。` ] : []),
    ],
    notes: [ '時間是預計抵達時間（已含交通與停車緩衝）。打開路線頁看地址、照片、補充說明與導航。' ],
    button: { label: '查看路線', path: `/master/route?date=${date}` },
  });
}

// 完工（C-09）
function completedFlex( orderId: string ): LineMessage {
  return card({
    alt: '師傅已完工，預授權已取消',
    kicker: '師傅已完工', title: '施工費請直接支付給師傅',
    lines: [ '$300 預授權已取消，額度釋放時間依發卡銀行而定。' ],
    notes: [ '謝謝您使用水電預約小幫手！評價只給平台參考，不會公開。' ],
    button: { label: '評價師傅', path: `/orders/${orderId}` },
  });
}

// 只估價，未施工：出車費由師傅現場收（平台不知道收了沒，所以寫「請直接支付」）；$300 一樣解除、不收
function estimateOnlyFlex( orderId: string ): LineMessage {
  return card({
    alt: '師傅已到場估價，這次未施工',
    kicker: '師傅已到場估價', title: '這次未施工',
    lines: [
      '出車費請直接支付給師傅，金額以師傅現場說明為準。',
      '$300 預授權已取消，額度釋放時間依發卡銀行而定。',
    ],
    notes: [ '之後想施工，可以再次預約。', '評價只給平台參考，不會公開。' ],
    button: { label: '評價師傅', path: `/orders/${orderId}` },
  });
}
