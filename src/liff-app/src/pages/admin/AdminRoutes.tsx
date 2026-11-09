// 後台：排程（A-04、M-05、S-03）
// - 選日期：每位有單的師傅、路線是否排好、何時推播、每站預計抵達時間
// - 前一晚排程排不進的單與案主選擇結果
// - 手動重跑某天的排程（自動排程在 21:00 截止後由 tick 執行；這裡給排程不穩或處理完排不進的單時用）
// - 排程壓力測試：產生模擬訂單、用同一套 ORS 組法排程並檢查（不寫資料庫、不推播）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { dateLabel, dayRange, hhmm, orderStatusLabel, shortTime, slotText, taipeiDate } from '../../lib/format';
import { useCategories } from '../../lib/refData';
import { orsStress, ROUTE_COLS, scheduleDate, type DailyRoute } from '../../lib/route';
import { supabase } from '../../lib/supabase';
import UnableChoiceStatus, { type UnableEvent } from './UnableChoiceStatus';

interface FailedEvent extends UnableEvent {
  order_id: string;
  master_id: string;
  orders: { category: string } | null;
}

interface Order {
  id: string;
  category: string;
  district: string;
  address: string;
  slot_start: string;
  slot_end: string;
  status: string;
  assigned_master_id: string;
  eta: string | null;
  eta_notified_at: string | null;
  route_failed_at: string | null;
  route_failed_note: string | null;
  master_cancelled_at: string | null;
  estimate_only: boolean;
}

export default function AdminRoutes() {
  const { me } = useAuth();
  const categories = useCategories();
  const [ date, setDate ] = useState( taipeiDate( 1 ));
  const [ failedEvents, setFailedEvents ] = useState<FailedEvent[]>([]);
  const [ orders, setOrders ] = useState<Order[]>();
  const [ routes, setRoutes ] = useState<DailyRoute[]>([]);
  const [ names, setNames ] = useState<Record<string, string>>({});
  const [ error, setError ] = useState<string>();
  const [ busy, setBusy ] = useState( false );
  const [ runResult, setRunResult ] = useState<string>();
  // 存字串：清空時就是空字串，不會變回 0
  const [ stressM, setStressM ] = useState( '3' );
  const [ stressN, setStressN ] = useState( '6' );
  const [ stress, setStress ] = useState<string>();
  const [ beforeCutoff, setBeforeCutoff ] = useState( false ); // 還沒到預約日前一晚 21:00 派單截止

  const load = useCallback( async () => {
    setError( undefined );
    setBeforeCutoff( Date.now() < Date.parse( `${date}T21:00:00+08:00` ) - 86400_000 );
    const [ from, to ] = dayRange( date );
    const [ o, r, u, f ] = await Promise.all([
      supabase.from( 'orders' )
        .select( 'id, category, district, address, slot_start, slot_end, status, assigned_master_id, eta, eta_notified_at, ' +
          'route_failed_at, route_failed_note, master_cancelled_at, estimate_only' )
        .gte( 'slot_start', from ).lt( 'slot_start', to ).not( 'assigned_master_id', 'is', null )
        .in( 'status', [ 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress', 'completed', 'cancelled' ])
        .order( 'slot_start' ),
      supabase.from( 'daily_routes' ).select( ROUTE_COLS ).eq( 'route_date', date ),
      supabase.from( 'users' ).select( 'id, name' ),
      supabase.from( 'master_unable_events' )
        .select( 'id, order_id, master_id, source, reason, deadline, choice, new_slot_start, new_slot_end, ' +
          'orders!master_unable_events_order_id_fkey(category)' )
        .eq( 'source', 'unschedulable' ).gte( 'deadline', from ).lt( 'deadline', to ).order( 'deadline' ),
    ]);
    if ( o.error || r.error || u.error || f.error ) {
      return setError(( o.error ?? r.error ?? u.error ?? f.error )!.message );
    }
    setFailedEvents( f.data as unknown as FailedEvent[]);
    setOrders( o.data as unknown as Order[]);
    setRoutes(( r.data ?? []) as DailyRoute[]);
    setNames( Object.fromEntries(( u.data ?? []).map(( x ) => [ x.id, x.name ?? x.id.slice( 0, 6 )])));
  }, [ date ]);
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
  const masterIds = [ ...( orders ?? []).map(( o ) => o.assigned_master_id ), ...routes.map(( r ) => r.master_id )];
  const masters = [ ...new Set( masterIds )];
  const eventOrderIds = new Set( failedEvents.map(( e ) => e.order_id ));
  const failed = ( orders ?? []).filter(( o ) =>
    o.route_failed_at && o.status === 'accepted' && !eventOrderIds.has( o.id ));

  async function rerun() {
    setBusy( true );
    setRunResult( undefined );
    try {
      const r = await scheduleDate( date );
      setRunResult( r.results.length
        ? r.results.map(( x ) => `${names[ x.master_id as string ] ?? '—'}：${x.outcome}` +
            ( x.stops != null ? `（${x.stops} 站、排不進 ${x.failed}、推播案主 ${x.notified}）` : '' ) +
            ( x.error ? ` ${x.error}` : '' ) +
            (( x.violations as string[] | undefined )?.length ? `\n  檢查：${( x.violations as string[]).join( '；' )}` : '' ))
          .join( '\n' )
        : '這天沒有已接的單。' );
      await load();
    } catch ( e ) {
      setRunResult( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  return (
    <div className="page wide">
      <Link to="/admin" className="link-btn">‹ 後台</Link>
      <h1>排程</h1>
      <p className="muted small">每晚 21:00 派單截止後，系統每 5 分鐘檢查一次，自動排好隔天路線並推播師傅與案主。</p>

      <div className="pick-row">
        {[ 0, 1, 2 ].map(( n ) => (
          <button key={ n } type="button" className={ taipeiDate( n ) === date ? 'btn primary' : 'btn' }
            onClick={() => setDate( taipeiDate( n ))}>
            {[ '今天', '明天', '後天' ][ n ]}
          </button>
        ))}
        <input className="input" type="date" value={ date } style={{ marginTop: 0 }}
          onChange={( e ) => e.target.value && setDate( e.target.value )} />
      </div>
      <h2>{ dateLabel( date )}</h2>
      { error && <p className="err">{ error }</p> }
      { !orders && !error && <p className="muted">載入中…</p> }

      { failed.length + failedEvents.length > 0 && (
        <section className="card notice">
          <strong>排不進路線的單（{ failed.length + failedEvents.length }）</strong>
          { failedEvents.map(( e ) => (
            <div key={ e.id } className="small">
              #{ e.order_id.slice( 0, 8 ).toUpperCase()}｜{ e.orders && `${catName( e.orders.category )}｜` }
              { names[ e.master_id ] ?? '—' }｜{ e.reason }
              <div>已自動轉案主選擇｜<UnableChoiceStatus event={ e } /></div>
            </div>
          ))}
          { failed.map(( o ) => (
            <div key={ o.id } className="small">
              #{ o.id.slice( 0, 8 ).toUpperCase()}｜{ catName( o.category )}｜{ slotText( o.slot_start, o.slot_end )}｜
              { names[ o.assigned_master_id ] ?? '—' }｜{ o.address }｜{ o.route_failed_note }
            </div>
          ))}
        </section>
      )}

      { orders && masters.length === 0 && <p className="muted">這天沒有已接的單。</p> }
      { masters.map(( m ) => {
        const route = routes.find(( r ) => r.master_id === m );
        const mine = ( orders ?? []).filter(( o ) => o.assigned_master_id === m );
        const seqOf = new Map(( route?.stops ?? []).flatMap(( s ) => ( s.type === 'order' ? [[ s.order_id, s.seq ]] : [])));
        return (
          <section key={ m } className="card admin-order">
            <div className="admin-head">
              <strong>{ names[ m ] ?? '—' }</strong>
              <span className={ route ? 'status-tag s-scheduled' : 'status-tag' }>{ route ? '已排程' : '尚未排程' }</span>
            </div>
            { route && (
              <div className="small muted">
                { shortTime( route.generated_at )} 排程
                { route.notified_at ? `、${shortTime( route.notified_at )} 推播師傅` : '、尚未推播師傅' }
                { route.depart_at && `｜建議 ${hhmm( route.depart_at )} 出發` }
                { route.total_drive_min != null && `｜車程 ${route.total_drive_min} 分` }
              </div>
            )}
            <table className="mini-table">
              <thead><tr><th>站</th><th>時段</th><th>預計抵達</th><th>狀態</th><th>項目</th></tr></thead>
              <tbody>
                {[ ...mine ].sort(( a, b ) => ( seqOf.get( a.id ) ?? 99 ) - ( seqOf.get( b.id ) ?? 99 )).map(( o ) => (
                  <tr key={ o.id }>
                    <td>{ seqOf.get( o.id ) ?? '—' }</td>
                    <td>{ hhmm( o.slot_start )}–{ hhmm( o.slot_end )}</td>
                    <td>{ o.eta ? hhmm( o.eta ) : '—' }{ o.eta && !o.eta_notified_at ? '（未推播）' : '' }</td>
                    <td>
                      { o.route_failed_at && o.status === 'accepted' ? '排不進'
                        : o.master_cancelled_at ? '無法前往' : orderStatusLabel( o )}
                    </td>
                    <td>{ catName( o.category )}｜{ o.district }</td>
                  </tr>
                ))}
              </tbody>
            </table>
            { route && route.stops.some(( s ) => s.type === 'personal' ) && (
              <div className="small muted">
                私人行程：{ route.stops.flatMap(( s ) => ( s.type === 'personal' ? [ `${hhmm( s.start )}–${hhmm( s.end )}` ] : []))
                  .join( '、' )}
              </div>
            )}
          </section>
        );
      })}

      <section className="card">
        <strong>重跑這天的排程</strong>
        <p className="muted small">
          這天有單的師傅全部重排；抵達時間有變的案主才會重新收到推播，師傅會收到更新後的路線。
          { beforeCutoff && ' 現在還沒到派單截止（前一晚 21:00），之後接的單會在截止後自動重排，時間有變會再通知案主。' }
        </p>
        <button type="button" className="btn" disabled={ busy } onClick={ rerun }>{ busy ? '排程中…' : '重跑排程' }</button>
        { runResult && <pre className="debug">{ runResult }</pre> }
      </section>

      <section className="card">
        <strong>排程壓力測試</strong>
        <p className="muted small">
          產生模擬師傅與訂單（台中市區、明天、時段隨機，約一半有中午私人行程），用前一晚排程同一套 ORS 組法排程，
          檢查抵達時間都在時段內、每站不重疊、私人行程照固定時間。不寫資料庫、不推播；每位模擬師傅用 1 次 ORS 額度。
          排不進是正常結果（時段塞不下），只要沒有排在時段外就算通過。
        </p>
        <div className="field two-col">
          <div>
            <label>模擬師傅（1～5）</label>
            <input
              className="input"
              type="number"
              min={ 1 }
              max={ 5 }
              value={ stressM }
              onChange={( e ) => setStressM( e.target.value )}
            />
          </div>
          <div>
            <label>每位訂單數（2～10）</label>
            <input
              className="input"
              type="number"
              min={ 2 }
              max={ 10 }
              value={ stressN }
              onChange={( e ) => setStressN( e.target.value )}
            />
          </div>
        </div>
        <button type="button" className="btn" disabled={ !stressM || !stressN } onClick={() => {
          setStress( '測試中…' );
          orsStress( Number( stressM ), Number( stressN ))
            .then(( r ) => setStress(( r.ok ? '✓ 通過\n' : '✗ 有問題\n' ) + JSON.stringify( r, null, 2 )))
            .catch(( e: Error ) => setStress( e.message ));
        }}>執行</button>
        { stress && <pre className="debug">{ stress }</pre> }
      </section>
    </div>
  );
}
