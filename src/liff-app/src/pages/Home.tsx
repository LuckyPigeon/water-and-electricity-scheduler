import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { liff } from '../lib/auth';
import { supabase } from '../lib/supabase';

const ROLE_LABEL = { customer: '案主', master: '師傅', admin: '管理者' } as const;

export default function Home() {
  const { profile, me, isNewUser } = useAuth();
  const [ orderCount, setOrderCount ] = useState<number | null>( null );

  useEffect(() => {
    supabase
      .from( 'orders' )
      .select( '*', { count: 'exact', head: true })
      .then(({ count }) => setOrderCount( count ?? 0 ));
  }, []);

  return (
    <div className="page">
      <h1>水電預約小幫手</h1>
      <p>
        { profile.displayName }，您好{ isNewUser && '（第一次登入，已建立帳號）' }
      </p>
      <p className="muted">
        身分：{ ROLE_LABEL[ me.role ]}　·　看得到 { orderCount ?? '…' } 筆訂單
      </p>

      <Link className="btn primary block" to="/order/new">我要預約水電</Link>
      {( me.role === 'master' || me.role === 'admin' ) && (
        <Link className="btn block" to="/master">師傅專區（派單、設定、私人行程）</Link>
      )}
      { me.role === 'admin' && (
        <Link className="btn block" to="/admin/dispatch">後台：派單狀態</Link>
      )}

      { import.meta.env.DEV || new URLSearchParams( window.location.search ).has( 'debug' ) ? (
        <pre className="debug">
          { JSON.stringify(
            { me, liffOS: liff.getOS(), inClient: liff.isInClient(), liffVersion: liff.getVersion()},
            null,
            2,
          )}
        </pre>
      ) : null }
    </div>
  );
}
