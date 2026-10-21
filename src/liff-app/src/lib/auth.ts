// LIFF 登入 → line-login Edge Function 驗證 ID token → 換成 Supabase session
// 流程與 W1 的登入測試頁（liff-web/index.html，已刪除）相同，只是搬成模組。
import liff from '@line/liff';
import { LIFF_ID, SUPABASE_KEY, SUPABASE_URL } from '../config';
import { supabase, type AppUser } from './supabase';

export interface LineProfile {
  userId: string;
  displayName: string;
  pictureUrl?: string;
}

export type LoginResult =
  | { kind: 'redirecting' } // 正在跳轉到 LINE 登入，畫面不用處理
  | { kind: 'ok'; profile: LineProfile; me: AppUser; isNewUser: boolean };

async function exchangeIdToken(): Promise<{ redirecting: boolean; isNewUser: boolean }> {
  const idToken = liff.getIDToken();
  if ( !idToken ) {
    throw new Error( '沒有 ID token（LIFF scope 要開 openid）' );
  }

  const res = await fetch( `${SUPABASE_URL}/functions/v1/line-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
    body: JSON.stringify({ id_token: idToken }),
  });
  const body = await res.json().catch(() => ({}));

  if ( !res.ok ) {
    // ID token 過期：登出 LIFF 再登入一次，拿新的 token
    if ( String( body.detail ?? '' ).toLowerCase().includes( 'expired' )) {
      liff.logout();
      liff.login({ redirectUri: window.location.href });
      return { redirecting: true, isNewUser: false };
    }
    throw new Error( `line-login 失敗：${res.status} ${body.error ?? ''} ${body.detail ?? ''}` );
  }

  const { error } = await supabase.auth.verifyOtp({ token_hash: body.token_hash, type: 'email' });
  if ( error ) {
    throw new Error( 'verifyOtp 失敗：' + error.message );
  }
  return { redirecting: false, isNewUser: Boolean( body.is_new_user )};
}

// 一定要用自己的 id 篩選：管理者依 RLS 看得到所有人的 users，不篩會一次拿到多筆
async function fetchMe(): Promise<AppUser | null> {
  const { data: { session }} = await supabase.auth.getSession();
  if ( !session ) {
    return null;
  }
  const { data, error } = await supabase
    .from( 'users' )
    .select( 'id, line_user_id, role, name' )
    .eq( 'id', session.user.id )
    .maybeSingle();
  if ( error ) {
    throw new Error( '讀取 users 失敗：' + error.message );
  }
  return data as AppUser | null;
}

// 只跑一次（React StrictMode 開發模式下 effect 會執行兩次）；失敗時清掉，下次呼叫可重試
let loginPromise: Promise<LoginResult> | null = null;
export function login(): Promise<LoginResult> {
  loginPromise ??= doLogin().catch(( e ) => {
    loginPromise = null;
    throw e;
  });
  return loginPromise;
}

async function doLogin(): Promise<LoginResult> {
  await liff.init({ liffId: LIFF_ID });
  if ( !liff.isLoggedIn()) {
    liff.login({ redirectUri: window.location.href });
    return { kind: 'redirecting' };
  }

  const profile = await liff.getProfile();

  // 1. 已有 session 就沿用，但要確認是同一個 LINE 帳號
  const { data: { session }} = await supabase.auth.getSession();
  let me: AppUser | null = null;
  if ( session ) {
    me = await fetchMe().catch(() => null );
    if ( !me || me.line_user_id !== profile.userId ) {
      await supabase.auth.signOut();
      me = null;
    }
  }

  // 2. 沒有 session → 走 line-login
  let isNewUser = false;
  if ( !me ) {
    const r = await exchangeIdToken();
    if ( r.redirecting ) {
      return { kind: 'redirecting' };
    }
    isNewUser = r.isNewUser;
    me = await fetchMe();
    if ( !me ) {
      throw new Error( '登入成功但讀不到 users 資料（檢查 RLS）' );
    }
  }

  return { kind: 'ok', profile, me, isNewUser };
}

export { liff };
