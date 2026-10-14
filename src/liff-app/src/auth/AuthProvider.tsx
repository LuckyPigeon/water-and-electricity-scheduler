import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { login, type LineProfile } from '../lib/auth';
import type { AppUser } from '../lib/supabase';

type AuthState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; profile: LineProfile; me: AppUser; isNewUser: boolean };

type ReadyAuth = Extract<AuthState, { status: 'ready' }>;

const AuthContext = createContext<ReadyAuth | null>( null );

// 登入完成才渲染 children，頁面裡可以直接假設已登入
export function AuthProvider({ children }: { children: ReactNode }) {
  const [ state, setState ] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    login()
      .then(( r ) => {
        if ( cancelled || r.kind === 'redirecting' ) {
          return;
        }
        setState({ status: 'ready', profile: r.profile, me: r.me, isNewUser: r.isNewUser });
      })
      .catch(( e: unknown ) => {
        if ( !cancelled ) {
          setState({ status: 'error', message: e instanceof Error ? e.message : String( e )});
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if ( state.status === 'loading' ) {
    return <div className="center muted">登入中…</div>;
  }
  if ( state.status === 'error' ) {
    return (
      <div className="page">
        <h2>登入失敗</h2>
        <p className="err">{ state.message }</p>
        <button className="btn" onClick={() => window.location.reload()}>重新整理</button>
      </div>
    );
  }
  return <AuthContext.Provider value={ state }>{ children }</AuthContext.Provider>;
}

export function useAuth(): ReadyAuth {
  const ctx = useContext( AuthContext );
  if ( !ctx ) {
    throw new Error( 'useAuth 必須在 AuthProvider 裡使用' );
  }
  return ctx;
}
