// 後台：派單狀態（A-01，只供查看；改派全部由系統自動處理）
// - 派出時間、等待時長、逾時／拒絕／試排排不進的改派紀錄
// - 所有師傅都排不進、已推播案主改時段的訂單，與案主是否已回應
// - 改時段也沒有師傅能接：系統已立即取消並通知管理者（012），顯示取消原因
// - 師傅回報無法前往與案主選擇結果（A-03）
// - ORS 自我測試（計劃第六章：W3 實測 ORS 是否接受 speed_factor）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { orsSelftest } from '../../lib/dispatch';
import { minutesSince, OFFER_RESPONSE_LABEL, orderStatusLabel, shortTime, slotText } from '../../lib/format';
import { useCategories } from '../../lib/refData';
import { supabase } from '../../lib/supabase';
import UnableChoiceStatus, { type UnableEvent } from './UnableChoiceStatus';

interface Offer {
  master_id: string;
  offered_at: string;
  response: string;
  responded_at: string | null;
  deadline_at: string | null;
  close_note: string | null;
}
interface Trial {
  master_id: string;
  estimated_ok: boolean | null;
  ors_ok: boolean | null;
  outcome: string;
  duration_used: number | null;
  created_at: string;
}
interface Order {
  id: string;
  category: string;
  district: string;
  slot_start: string;
  slot_end: string;
  status: string;
  created_at: string;
  assigned_master_id: string | null;
  needs_reschedule_at: string | null;
  reschedule_count: number;
  cancel_reason: string | null;
  priority_rematch_at: string | null;
  master_unable_events: UnableEvent[];
  master_cancelled_at: string | null;
  master_cancel_reason: string | null;
  estimate_only: boolean;
  dispatch_offers: Offer[];
  dispatch_trials: Trial[];
}

type Filter = 'active' | 'reschedule' | 'unable' | 'all';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'active', label: '派單中' },
  { key: 'reschedule', label: '等案主改時段' },
  { key: 'unable', label: '無法前往' },
  { key: 'all', label: '全部' },
];

export default function AdminDispatch() {
  const { me } = useAuth();
  const categories = useCategories();
  const [ orders, setOrders ] = useState<Order[]>();
  const [ names, setNames ] = useState<Record<string, string>>({});
  const [ filter, setFilter ] = useState<Filter>( 'active' );
  const [ error, setError ] = useState<string>();
  const [ ors, setOrs ] = useState<string>();

  const load = useCallback( async () => {
    setError( undefined );
    const since = new Date( Date.now() - 2 * 86400_000 ).toISOString();
    const [ o, u ] = await Promise.all([
      supabase.from( 'orders' )
        .select( 'id, category, district, slot_start, slot_end, status, created_at, assigned_master_id, ' +
          'needs_reschedule_at, reschedule_count, cancel_reason, master_cancelled_at, master_cancel_reason, estimate_only, ' +
          'priority_rematch_at, ' +
          'master_unable_events!master_unable_events_order_id_fkey(id, source, reason, deadline, choice, ' +
          'new_slot_start, new_slot_end), ' +
          'dispatch_offers(master_id, offered_at, response, responded_at, deadline_at, close_note), ' +
          'dispatch_trials(master_id, estimated_ok, ors_ok, outcome, duration_used, created_at)' )
        .gte( 'slot_end', since )
        .order( 'priority_rematch_at', { ascending: false, nullsFirst: false })
        .order( 'slot_start' )
        .order( 'id', { ascending: false, referencedTable: 'master_unable_events' })
        .limit( 1, { referencedTable: 'master_unable_events' })
        .limit( 200 ),
      supabase.from( 'users' ).select( 'id, name' ),
    ]);
    if ( o.error || u.error ) {
      return setError(( o.error ?? u.error )!.message );
    }
    // 優先處理排最前面，彼此依新時段早到晚（查詢先排優先單，確保都在 200 筆內）；其餘維持時段順序
    const rows = o.data as unknown as Order[];
    const priority = rows.filter(( r ) => r.priority_rematch_at )
      .sort(( a, b ) => Date.parse( a.slot_start ) - Date.parse( b.slot_start ));
    setOrders([ ...priority, ...rows.filter(( r ) => !r.priority_rematch_at )]);
    setNames( Object.fromEntries(( u.data ?? []).map(( x ) => [ x.id, x.name ?? x.id.slice( 0, 6 )])));
  }, []);
  // 用 setTimeout 讓第一次載入在 effect 之後才開始（避免在 effect 內同步 setState）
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

  const catName = ( c: string ) => categories.data?.find(( x ) => x.code === c )?.name ?? c;
  const shown = ( orders ?? []).filter(( o ) => {
    if ( filter === 'active' ) {
      return ( o.status === 'pending_dispatch' || o.status === 'dispatched' ) && !o.needs_reschedule_at;
    }
    if ( filter === 'reschedule' ) {
      return Boolean( o.needs_reschedule_at ) || ( o.reschedule_count > 0 && o.status !== 'cancelled' );
    }
    if ( filter === 'unable' ) {
      return o.master_unable_events.length > 0 || Boolean( o.master_cancelled_at );
    }
    return true;
  });

  return (
    <div className="page wide">
      <Link to="/admin" className="link-btn">‹ 後台</Link>
      <h1>派單狀態</h1>
      <p className="muted small">只供查看：逾時改派、排不進改派、通知案主改時段都由系統自動處理（每 5 分鐘檢查一次）。</p>

      <div className="chips" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        { FILTERS.map(( f ) => (
          <button key={ f.key } type="button" className={ filter === f.key ? 'chip selected' : 'chip' }
            onClick={() => setFilter( f.key )}>
            { f.label }
          </button>
        ))}
      </div>
      <button type="button" className="link-btn" onClick={ load }>重新整理</button>
      { error && <p className="err">{ error }</p> }
      { !orders && <p className="muted">載入中…</p> }
      { orders && shown.length === 0 && <p className="muted">沒有符合的訂單。</p> }

      { shown.map(( o ) => {
        const offers = [ ...o.dispatch_offers ].sort(( a, b ) => a.offered_at.localeCompare( b.offered_at ));
        const [ unable ] = o.master_unable_events;
        const pending = offers.find(( x ) => x.response === 'pending' );
        return (
          <section key={ o.id } className="card admin-order">
            <div className="admin-head">
              <strong>{ catName( o.category )}｜{ o.district }</strong>
              <span className={ `status-tag s-${o.status}` }>{ orderStatusLabel( o )}</span>
            </div>
            { o.priority_rematch_at && <strong className="small warn-text">優先處理</strong> }
            <div className="small">{ slotText( o.slot_start, o.slot_end )}　#{ o.id.slice( 0, 8 ).toUpperCase()}</div>
            <div className="small muted">下單 { shortTime( o.created_at )}
              { o.assigned_master_id && `　師傅：${names[ o.assigned_master_id ] ?? '—'}` }
              { pending && `　已等 ${minutesSince( pending.offered_at )} 分（期限 ${pending.deadline_at ? shortTime( pending.deadline_at ) : '—'}）` }
            </div>
            { o.needs_reschedule_at && (
              <div className="notice">所有師傅都排不進，{ shortTime( o.needs_reschedule_at )} 已推播案主改時段或撤單，案主尚未回應。</div>
            )}
            { !o.needs_reschedule_at && o.reschedule_count > 0 && (
              <div className="small">案主已改時段 { o.reschedule_count } 次</div>
            )}
            { o.status === 'cancelled' && o.cancel_reason && <div className="small muted">取消：{ o.cancel_reason }</div> }
            { unable ? (
              <div className="notice">
                { unable.source === 'master' ? '師傅回報無法前往' : '排不進路線' }：{ unable.reason }
                <div><UnableChoiceStatus event={ unable } /></div>
              </div>
            ) : o.master_cancelled_at && (
              <div className="notice">師傅回報無法前往（{ shortTime( o.master_cancelled_at )}）：{ o.master_cancel_reason }</div>
            )}
            { offers.length > 0 && (
              <table className="mini-table">
                <thead><tr><th>師傅</th><th>派出</th><th>結果</th><th>回應</th></tr></thead>
                <tbody>
                  { offers.map(( f ) => (
                    <tr key={ f.master_id }>
                      <td>{ names[ f.master_id ] ?? '—' }</td>
                      <td>{ shortTime( f.offered_at )}</td>
                      <td>{ OFFER_RESPONSE_LABEL[ f.response ] ?? f.response }{ f.close_note ? `（${f.close_note}）` : '' }</td>
                      <td>{ f.responded_at ? `${Math.round(( Date.parse( f.responded_at ) - Date.parse( f.offered_at )) / 60000 )} 分` : '—' }</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            { o.dispatch_trials.length > 0 && (
              <div className="small muted">
                試排：{ o.dispatch_trials.map(( t ) =>
                  `${names[ t.master_id ] ?? '—'} ${t.duration_used ?? '?'}分 估算${t.estimated_ok ? '✓' : '✗'}／ORS${t.ors_ok == null ? '?' : t.ors_ok ? '✓' : '✗'}（${t.outcome}）`,
                ).join( '；' )}
              </div>
            )}
          </section>
        );
      })}

      <section className="card">
        <strong>ORS 自我測試</strong>
        <p className="muted small">確認 ORS 公開 API 接不接受 speed_factor（行車 ×1.3）與自訂矩陣；結果用來設定 ORS_TRAVEL_MODE。</p>
        <button type="button" className="btn" onClick={() => {
          setOrs( '測試中…' );
          orsSelftest().then(( r ) => setOrs( JSON.stringify( r, null, 2 ))).catch(( e: Error ) => setOrs( e.message ));
        }}>執行</button>
        { ors && <pre className="debug">{ ors }</pre> }
      </section>
    </div>
  );
}
