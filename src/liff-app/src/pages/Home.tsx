import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { liff } from '../lib/auth';
import { ORDER_STATUS_LABEL, slotText } from '../lib/format';
import { supabase } from '../lib/supabase';

const ROLE_LABEL = { customer: '案主', master: '師傅', admin: '管理者' } as const;

interface MyOrder {
  id: string;
  slot_start: string;
  slot_end: string;
  status: string;
  needs_reschedule_at: string | null;
}

export default function Home() {
  const { profile, me, isNewUser } = useAuth();
  const [ orderCount, setOrderCount ] = useState<number | null>( null );
  const [ mine, setMine ] = useState<MyOrder[]>();

  useEffect(() => {
    supabase
      .from( 'orders' )
      .select( '*', { count: 'exact', head: true })
      .then(({ count }) => setOrderCount( count ?? 0 ));
    // 我的預約：最近 10 筆（取消、查看抵達時間都從這裡進）
    supabase
      .from( 'orders' )
      .select( 'id, slot_start, slot_end, status, needs_reschedule_at' )
      .eq( 'customer_id', me.id )
      .order( 'slot_start', { ascending: false })
      .limit( 10 )
      .then(({ data }) => setMine(( data ?? []) as MyOrder[]));
  }, [ me.id ]);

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
        <>
          <Link className="btn block" to="/admin/dispatch">後台：派單狀態</Link>
          <Link className="btn block" to="/admin/routes">後台：排程</Link>
          <Link className="btn block" to="/admin/cancels">後台：取消紀錄</Link>
        </>
      )}

      { mine && mine.length > 0 && (
        <>
          <h2>我的預約</h2>
          <ul className="list">
            { mine.map(( o ) => (
              <li key={ o.id }>
                <Link className="list-item link" to={ `/orders/${o.id}` }>
                  <div>
                    <div className="small">{ slotText( o.slot_start, o.slot_end )}</div>
                    <div className="small muted">
                      { o.needs_reschedule_at && o.status === 'pending_dispatch' ? '請改選時段' : ORDER_STATUS_LABEL[ o.status ] ?? o.status }
                    </div>
                  </div>
                  <span aria-hidden>›</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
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
