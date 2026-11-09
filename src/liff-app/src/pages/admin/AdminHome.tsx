// 後台首頁 /admin：各後台頁面的入口，旁邊標出需要處理的數量（管理者一打開就知道今天有什麼要處理）
// - 派單狀態：派單中、等案主改時段、師傅回報無法前往（還沒過時段的）
// - 排程：前一晚排程排不進、還是已接單的（還沒過時段的）
// - 取消紀錄：近 30 天案主取消、還沒標記類型的
// - 出車補償：每月彙總、轉帳資料、已匯款（A-02）
// - 回報問題：還沒結案的數量（A-05 L2：內容在 Supabase 的 disputes 資料表看，後台列表屬 Patch 2）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { taipeiDate } from '../../lib/format';
import { supabase } from '../../lib/supabase';

interface Counts {
  dispatching: number;
  priority: number;
  reschedule: number;
  unable: number;
  routeFailed: number;
  unmarked: number;
  disputes: number;
}

export default function AdminHome() {
  const { me } = useAuth();
  const [ counts, setCounts ] = useState<Counts>();
  const [ calendarDays, setCalendarDays ] = useState<number>(); // 政府辦公日曆：今天起 8 天有幾天有資料
  const [ error, setError ] = useState<string>();

  const load = useCallback( async () => {
    setError( undefined );
    const now = new Date().toISOString();
    const since = new Date( Date.now() - 30 * 86400_000 ).toISOString();
    const count = { count: 'exact' as const, head: true };
    const [ d, p, r, u, f, c, x ] = await Promise.all([
      supabase.from( 'orders' ).select( 'id', count )
        .in( 'status', [ 'pending_dispatch', 'dispatched' ]).is( 'needs_reschedule_at', null ).gte( 'slot_end', now ),
      supabase.from( 'orders' ).select( 'id', count ).not( 'priority_rematch_at', 'is', null ),
      supabase.from( 'orders' ).select( 'id', count )
        .eq( 'status', 'pending_dispatch' ).not( 'needs_reschedule_at', 'is', null ),
      supabase.from( 'orders' ).select( 'id', count )
        .not( 'master_cancelled_at', 'is', null ).is( 'route_failed_at', null )
        .in( 'status', [ 'accepted', 'scheduled' ]).gte( 'slot_end', now ),
      supabase.from( 'orders' ).select( 'id', count )
        .not( 'route_failed_at', 'is', null ).eq( 'status', 'accepted' ).gte( 'slot_end', now ),
      supabase.from( 'orders' ).select( 'id', count )
        .eq( 'status', 'cancelled' ).eq( 'cancelled_by', 'customer' ).is( 'cancel_type', null ).gte( 'cancelled_at', since ),
      supabase.from( 'disputes' ).select( 'id', count ).neq( 'status', 'closed' ),
    ]);
    const cal = await supabase.from( 'gov_calendar' ).select( 'day', count )
      .gte( 'day', taipeiDate( 0 )).lte( 'day', taipeiDate( 7 ));
    setCalendarDays( cal.error ? undefined : cal.count ?? 0 );
    const err = d.error ?? p.error ?? r.error ?? u.error ?? f.error ?? c.error ?? x.error;
    if ( err ) {
      return setError( err.message );
    }
    setCounts({
      dispatching: d.count ?? 0, priority: p.count ?? 0, reschedule: r.count ?? 0, unable: u.count ?? 0,
      routeFailed: f.count ?? 0, unmarked: c.count ?? 0, disputes: x.count ?? 0,
    });
  }, []);
  useEffect(() => {
    const t = setTimeout( load, 0 );
    return () => clearTimeout( t );
  }, [ load ]);

  if ( me.role !== 'admin' ) {
    return (
      <div className="page">
        <h2>只有管理者可以看</h2>
        <Link to="/">回首頁</Link>
      </div>
    );
  }

  const n = ( v: number | undefined ) => ( v === undefined ? '…' : String( v ));

  return (
    <div className="page">
      <Link to="/" className="link-btn">‹ 首頁</Link>
      <h1>後台</h1>
      { error && <p className="err">{ error }</p> }
      { calendarDays !== undefined && calendarDays < 8 && (
        <p className="notice">
          政府辦公日曆缺少未來 7 天的資料，時段頁暫時只用週六、週日判斷假日。請照 Supabase_建置步驟.md「政府辦公日曆匯入」匯入新年度。
        </p>
      )}
      <ul className="list">
        <li>
          <Link className="list-item link" to="/admin/dispatch">
            <div>
              <strong>派單狀態</strong>
              <div className="small muted">派單中 { n( counts?.dispatching )}</div>
              <Badges items={[
                [ '優先處理', counts?.priority ],
                [ '等案主改時段', counts?.reschedule ],
                [ '師傅無法前往', counts?.unable ],
              ]} />
            </div>
            <span aria-hidden>›</span>
          </Link>
        </li>
        <li>
          <Link className="list-item link" to="/admin/routes">
            <div>
              <strong>排程</strong>
              <div className="small muted">各師傅的路線、重跑排程、排程壓力測試</div>
              <Badges items={[[ '排不進路線', counts?.routeFailed ]]} />
            </div>
            <span aria-hidden>›</span>
          </Link>
        </li>
        <li>
          <Link className="list-item link" to="/admin/cancels">
            <div>
              <strong>取消紀錄</strong>
              <div className="small muted">異常旗標、標記取消類型與補償金額</div>
              <Badges items={[[ '案主取消未標記', counts?.unmarked ]]} />
            </div>
            <span aria-hidden>›</span>
          </Link>
        </li>
        <li>
          <Link className="list-item link" to="/admin/comp">
            <div>
              <strong>出車補償</strong>
              <div className="small muted">每月彙總、師傅轉帳資料、標記已匯款</div>
            </div>
            <span aria-hidden>›</span>
          </Link>
        </li>
        <li className="list-item">
          <div>
            <strong>回報問題</strong>
            <Badges items={[[ '未結案', counts?.disputes ]]} />
            <div className="small muted">內容請到 Supabase 的 disputes 資料表（或檢視 dispute_list）查看與更新狀態。</div>
          </div>
        </li>
      </ul>
      <button type="button" className="link-btn" onClick={ load }>重新整理</button>
    </div>
  );
}

// 需要處理的數量：大於 0 才標橘色
function Badges({ items }: { items: [ string, number | undefined ][]}) {
  return (
    <div className="small">
      { items.map(([ label, v ], i ) => (
        <span key={ label } className={ v ? 'warn-text' : 'muted' }>
          { i > 0 && '　' }{ label } { v === undefined ? '…' : v }
        </span>
      ))}
    </div>
  );
}
