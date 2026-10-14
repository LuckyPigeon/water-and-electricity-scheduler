// =====================================================================
// Edge Function: line-login
// LIFF 登入 → Supabase session
//
// 流程：
//   1. 前端送來 LIFF 的 ID token（liff.getIDToken()）
//   2. 向 LINE 驗證 ID token，取得 sub（LINE userId）與名稱
//   3. 依 line_user_id 找 public.users；沒有就建立 auth user + public.users（role 預設 customer）
//   4. 產生一次性登入 token（magic link 的 hashed_token，不寄信）回傳前端
//   5. 前端呼叫 supabase.auth.verifyOtp({ token_hash, type: 'email' }) 換成 session
//
// 需要的 Secrets（Dashboard → Edge Functions → Secrets）：
//   LINE_LOGIN_CHANNEL_ID  LINE Login channel 的 Channel ID（純數字，不是 LIFF ID）
//   ALLOWED_ORIGINS        允許呼叫的前端網址，逗號分隔，例如 https://xxx.netlify.app
//                          （未設定時允許任何來源，只建議開發初期使用）
// SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY 由 Supabase 自動提供，不用設定。
//
// 部署時要關閉「Verify JWT」：呼叫這支函式時使用者還沒登入，沒有 JWT。
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const LINE_CHANNEL_ID = Deno.env.get( 'LINE_LOGIN_CHANNEL_ID' ) ?? '';
const SUPABASE_URL = Deno.env.get( 'SUPABASE_URL' ) ?? '';
const SERVICE_ROLE_KEY = Deno.env.get( 'SUPABASE_SERVICE_ROLE_KEY' ) ?? '';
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

function json( body: unknown, status: number, cors: Record<string, string> ): Response {
  return new Response( JSON.stringify( body ), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

type LineClaims = {
  sub?: string;
  name?: string;
  error?: string;
  error_description?: string;
};

Deno.serve( async ( req: Request ) => {
  const cors = corsHeaders( req.headers.get( 'origin' ));
  try {
    return await handle( req, cors );
  } catch ( e ) {
    // 任何未預期錯誤也帶 CORS 標頭回傳，前端才看得到錯誤內容
    return json({ error: 'unexpected', detail: String( e )}, 500, cors );
  }
});

async function handle( req: Request, cors: Record<string, string> ): Promise<Response> {
  if ( req.method === 'OPTIONS' ) {
    return new Response( 'ok', { headers: cors });
  }
  if ( req.method !== 'POST' ) {
    return json({ error: 'method_not_allowed' }, 405, cors );
  }

  if ( !LINE_CHANNEL_ID || !SUPABASE_URL || !SERVICE_ROLE_KEY ) {
    return json({ error: 'server_not_configured' }, 500, cors );
  }

  // ---------- 1. 讀取 ID token ----------
  let idToken: string | undefined;
  try {
    const body = await req.json();
    idToken = typeof body?.id_token === 'string' ? body.id_token : undefined;
  } catch {
    // body 不是 JSON
  }
  if ( !idToken ) {
    return json({ error: 'missing_id_token' }, 400, cors );
  }

  // ---------- 2. 向 LINE 驗證 ----------
  let verifyRes: Response;
  let claims: LineClaims;
  try {
    verifyRes = await fetch( 'https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: LINE_CHANNEL_ID }),
    });
    claims = ( await verifyRes.json()) as LineClaims;
  } catch ( e ) {
    return json({ error: 'line_verify_unreachable', detail: String( e )}, 502, cors );
  }
  if ( !verifyRes.ok || !claims.sub ) {
    // 常見：IdToken expired（前端應 liff.logout() 後重新 liff.login()）
    return json(
      { error: 'invalid_id_token', detail: claims.error_description ?? claims.error ?? 'unknown' },
      401,
      cors,
    );
  }
  const lineUserId = claims.sub;
  const lineName = claims.name ?? null;

  const admin = createClient( SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  // Supabase 會把 email 轉小寫，這裡統一用小寫
  const email = `${lineUserId.toLowerCase()}@line.local`;

  // ---------- 3. 找或建立使用者 ----------
  const { data: existing, error: selectErr } = await admin
    .from( 'users' )
    .select( 'id' )
    .eq( 'line_user_id', lineUserId )
    .maybeSingle();
  if ( selectErr ) {
    return json({ error: 'db_select_failed', detail: selectErr.message }, 500, cors );
  }

  if ( !existing ) {
    const { error: createErr } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { line_user_id: lineUserId, name: lineName },
    });
    // auth user 已存在（例如上次建立到一半）就沿用，其他錯誤才中止
    const alreadyExists = createErr &&
      ( createErr.code === 'email_exists' || /already been registered/i.test( createErr.message ));
    if ( createErr && !alreadyExists ) {
      return json({ error: 'create_user_failed', detail: createErr.message }, 500, cors );
    }
  }

  // ---------- 4. 產生一次性登入 token（不寄信） ----------
  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
  });
  const tokenHash = link?.properties?.hashed_token;
  if ( linkErr || !tokenHash || !link?.user ) {
    return json({ error: 'generate_link_failed', detail: linkErr?.message ?? 'no token' }, 500, cors );
  }

  if ( !existing ) {
    const { error: insertErr } = await admin
      .from( 'users' )
      .upsert(
        { id: link.user.id, line_user_id: lineUserId, name: lineName },
        { onConflict: 'id', ignoreDuplicates: true },
      );
    if ( insertErr ) {
      return json({ error: 'db_insert_failed', detail: insertErr.message }, 500, cors );
    }
  }

  return json({ token_hash: tokenHash, is_new_user: !existing }, 200, cors );
}
