// 師傅當日路線 /master/route?date=YYYY-MM-DD（M-06、M-07）
// - 前一晚 21:00 後排好的路線（daily_routes）：順序、預計抵達時間、建議出發時間、私人行程
// - 每站：地址、照片／影片、房屋資訊、案主補充資訊、我的說明、導航
// - 開始施工（只能預約當天；管理者測試帳號可提前）→ 完工（可選填實收金額，僅紀錄；可勾「只估價，未施工」）
// - 還沒排程（21:00 前）或排不進路線的單，列在下面
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import InfoTip from '../../components/InfoTip';
import { dateLabel, dayRange, hhmm, propertyText, shortTime, slotText, taipeiDate, type PropertyInfo } from '../../lib/format';
import { signedUrls } from '../../lib/media';
import { intakeLines } from '../../lib/intake';
import { ROUTE_SLOT_NOTE_TIP } from '../../lib/notes';
import { useCategories } from '../../lib/refData';
import {
  COMPLETE_TEXT, completeWork, navUrl, ROUTE_COLS, START_TEXT, startWork,
  type DailyRoute, type RouteStop,
} from '../../lib/route';
import { supabase } from '../../lib/supabase';

interface Order {
  id: string;
  category: string;
  district: string;
  address: string;
  lat: number | null;
  lng: number | null;
  property_info: PropertyInfo;
  media_paths: string[];
  customer_note: string | null;
  master_note: string | null;
  slot_note: string | null;
  intake_answers: Record<string, string> | null;
  description: string | null;
  slot_start: string;
  slot_end: string;
  estimated_duration: number | null;
  default_duration: number | null;
  status: string;
  eta: string | null;
  started_at: string | null;
  completed_at: string | null;
  estimate_only: boolean;
  route_failed_at: string | null;
  master_cancelled_at: string | null;
}

const ORDER_COLS = 'id, category, district, address, lat, lng, property_info, media_paths, customer_note, master_note, ' +
  'slot_note, intake_answers, description, slot_start, slot_end, estimated_duration, default_duration, status, eta, started_at, completed_at, route_failed_at, ' +
  'master_cancelled_at, estimate_only';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default function RoutePage() {
  const { me } = useAuth();
  const categories = useCategories();
  const [ params, setParams ] = useSearchParams();
  const qd = params.get( 'date' ) ?? '';
  const date = DATE_RE.test( qd ) ? qd : taipeiDate( 0 );

  const [ route, setRoute ] = useState<DailyRoute | null>();
  const [ orders, setOrders ] = useState<Order[]>();
  const [ rematchedIds, setRematchedIds ] = useState<string[]>([]);
  const [ media, setMedia ] = useState<Record<string, string>>({});
  const [ error, setError ] = useState<string>();

  const load = useCallback( async () => {
    setError( undefined );
    const [ from, to ] = dayRange( date );
    const [ r, o ] = await Promise.all([
      supabase.from( 'daily_routes' ).select( ROUTE_COLS ).eq( 'master_id', me.id ).eq( 'route_date', date ).maybeSingle(),
      supabase.from( 'orders' ).select( ORDER_COLS ).eq( 'assigned_master_id', me.id )
        .gte( 'slot_start', from ).lt( 'slot_start', to )
        .in( 'status', [ 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress', 'completed', 'cancelled' ])
        .order( 'slot_start' ),
    ]);
    if ( r.error || o.error ) {
      return setError(( r.error ?? o.error )!.message );
    }
    const rows = ( o.data ?? []) as unknown as Order[];
    const dailyRoute = ( r.data as DailyRoute ) ?? null;
    const missingIds = ( dailyRoute?.stops ?? []).flatMap(( s ) =>
      s.type === 'order' && !rows.some(( row ) => row.id === s.order_id ) ? [ s.order_id ] : []);
    let rematched: string[] = [];
    if ( missingIds.length > 0 ) {
      const { data, error: offerError } = await supabase.from( 'dispatch_offers' ).select( 'order_id' )
        .eq( 'master_id', me.id ).eq( 'response', 'declined' ).eq( 'decline_scope', 'order' )
        .eq( 'close_note', '師傅無法前往' ).in( 'order_id', missingIds );
      if ( offerError ) {
        return setError( offerError.message );
      }
      rematched = data.map(( offer ) => offer.order_id );
    }
    setRematchedIds( rematched );
    setRoute( dailyRoute );
    setOrders( rows );
    setMedia( await signedUrls( rows.flatMap(( x ) => x.media_paths )));
  }, [ date, me.id ]);
  useEffect(() => {
    const t = setTimeout( load, 0 );
    return () => clearTimeout( t );
  }, [ load ]);

  const catName = ( c: string ) => categories.data?.find(( x ) => x.code === c )?.name ?? c;
  const byId = new Map(( orders ?? []).map(( o ) => [ o.id, o ]));
  const routed = new Set(( route?.stops ?? []).flatMap(( s ) => ( s.type === 'order' ? [ s.order_id ] : [])));
  // 不在路線裡的單：還沒排程（21:00 前）、排不進、回報無法前往；已取消且不在路線裡的不顯示
  const others = ( orders ?? []).filter(( o ) => !routed.has( o.id ) && o.status !== 'cancelled' );

  const tabs = [ taipeiDate( 0 ), taipeiDate( 1 )];

  return (
    <div className="page">
      <Link to="/master" className="link-btn">‹ 師傅專區</Link>
      <h1>路線</h1>
      <div className="chips" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
        { tabs.map(( d, i ) => (
          <button key={ d } type="button" className={ d === date ? 'chip selected' : 'chip' }
            onClick={() => setParams({ date: d })}>
            { i === 0 ? '今天' : '明天' } { dateLabel( d ).split( ' ' ).pop()}
          </button>
        ))}
      </div>
      { !tabs.includes( date ) && <p className="small muted">{ dateLabel( date )}</p> }
      { error && <p className="err">{ error }</p> }
      {( route === undefined || !orders ) && !error && <p className="muted">載入中…</p> }

      { route && (
        <p className="small">
          共 { route.stops.filter(( s ) => s.type === 'order' ).length } 站
          { route.depart_at && <>，建議 <strong>{ hhmm( route.depart_at )}</strong> 出發</> }
          { route.total_drive_min != null && `，車程約 ${route.total_drive_min} 分` }
          <span className="muted">（{ shortTime( route.generated_at )} 排程）</span>
        </p>
      )}
      { route === null && orders && orders.length > 0 && (
        <p className="notice">這天的路線還沒排好：預約日前一晚 21:00 派單截止後，系統會排好路線並用 LINE 通知你。</p>
      )}
      { orders?.length === 0 && route === null && <p className="muted">這天沒有已接的單。</p> }

      { route && route.stops.some(( s ) => s.type === 'order' ) && (
        <p className="muted small">案主現場要求加做時，先看「下一個行程」來不來得及；來不及就請案主另外預約。</p>
      )}

      { route?.stops.map(( s, i ) => (
        s.type === 'personal'
          ? <PersonalRow key={ `p${s.job_id}` } stop={ s } />
          : rematchedIds.includes( s.order_id ) ? (
            <section key={ s.order_id } className="card route-stop cancelled">
              <div className="admin-head">
                <strong>第 { s.seq } 站</strong>
                <span className="status-tag">無法前往</span>
              </div>
            </section>
          ) : byId.get( s.order_id ) && (
            <StopCard key={ s.order_id } seq={ s.seq } order={ byId.get( s.order_id )! } eta={ s.eta } media={ media }
              catName={ catName } onChanged={ load } next={ nextText( route.stops, i, byId )} />
          )
      ))}

      { others.length > 0 && (
        <>
          <h2>{ route ? '沒有排進路線的單' : '已接的單' }</h2>
          { others.map(( o ) => (
            <StopCard key={ o.id } order={ o } media={ media } catName={ catName } onChanged={ load }
              note={
                o.route_failed_at
                  ? '前一晚排程排不進這張單。'
                  : undefined
              } />
          ))}
        </>
      )}
      <p className="muted small">時間是預計抵達時間（已含交通與停車緩衝），一定在案主選的時段內。</p>
    </div>
  );
}

// 這一站之後的下一個行程：下一站仍可前往的訂單或私人行程；沒有就是最後一站
function nextText( stops: RouteStop[], i: number, byId: Map<string, Order> ): string {
  for ( const s of stops.slice( i + 1 )) {
    if ( s.type === 'personal' ) {
      return `下一個行程：${hhmm( s.start )} 私人行程`;
    }
    const order = byId.get( s.order_id );
    if ( order && order.status !== 'cancelled' && !order.master_cancelled_at ) {
      return `下一個行程：第 ${s.seq} 站，預計 ${hhmm( s.eta )} 抵達`;
    }
  }
  return '這是這天最後一站';
}

function PersonalRow({ stop }: { stop: Extract<RouteStop, { type: 'personal' }> }) {
  return (
    <div className="card route-personal small">
      { hhmm( stop.start )}–{ hhmm( stop.end )}　私人行程{ stop.note ? `：${stop.note}` : '' }
    </div>
  );
}

function StopCard({ seq, order: o, eta, media, catName, onChanged, note, next }: {
  seq?: number;
  next?: string;
  order: Order;
  eta?: string;
  media: Record<string, string>;
  catName: ( c: string ) => string;
  onChanged: () => Promise<void> | void;
  note?: string;
}) {
  const [ busy, setBusy ] = useState( false );
  const [ msg, setMsg ] = useState<string>();
  const [ amount, setAmount ] = useState( '' );
  const [ confirmDone, setConfirmDone ] = useState( false );
  const [ estimateOnly, setEstimateOnly ] = useState( false );
  const cancelled = o.status === 'cancelled';
  const canStart = [ 'accepted', 'scheduled', 'departed', 'arrived' ].includes( o.status ) && !o.master_cancelled_at;

  async function run( fn: () => Promise<string> ) {
    setBusy( true );
    setMsg( undefined );
    try {
      setMsg( await fn());
      await onChanged();
    } catch ( e ) {
      setMsg( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  return (
    <section className={ cancelled ? 'card route-stop cancelled' : 'card route-stop' }>
      <div className="admin-head">
        <strong>
          { seq != null && `${seq}. ` }
          { eta ? `預計 ${hhmm( eta )} 抵達` : slotText( o.slot_start, o.slot_end )}
        </strong>
        <span className={ `status-tag s-${o.status}` } style={{ flexShrink: 0 }}>
          { o.master_cancelled_at ? '無法前往'
            : cancelled ? '案主已取消'
              : o.status === 'completed' ? ( o.estimate_only ? '只估價，未施工' : '已完工' )
                : o.status === 'in_progress' ? '施工中' : '待施工' }
        </span>
      </div>
      { o.slot_note && !cancelled && (
        <div className="slot-note-warn small">
          ⚠ 案主備註：{ o.slot_note }
          <InfoTip label="備註時間怎麼安排">
            { ROUTE_SLOT_NOTE_TIP.map(( t ) => <span key={ t } className="tip-line">{ t }</span> )}
          </InfoTip>
        </div>
      )}
      <div className="small muted">
        {[
          catName( o.category ),
          eta ? slotText( o.slot_start, o.slot_end ) : null,
          `施工約 ${o.estimated_duration ?? o.default_duration ?? '?'} 分`,
        ].filter( Boolean ).join( '｜' )}
      </div>
      { next && !cancelled && !o.master_cancelled_at && o.status !== 'completed' && <div className="small">{ next }</div> }
      { note && <p className="notice small">{ note }</p> }
      { o.master_cancelled_at && !o.route_failed_at && (
        <p className="notice small">已回報無法前往，已通知案主選擇。</p>
      )}
      <div>{ o.address }</div>
      { propertyText( o.property_info ) && <div className="small">{ propertyText( o.property_info )}</div> }
      { intakeLines( o.intake_answers ).length > 0 && <div className="small">{ intakeLines( o.intake_answers ).join( '・' )}</div> }
      { o.description && <div className="small">問題描述：{ o.description }</div> }
      { o.customer_note && <div className="notice small">案主補充：{ o.customer_note }</div> }
      { o.master_note && <div className="small muted">我的說明：{ o.master_note }</div> }

      { o.media_paths.length > 0 && !cancelled && (
        <div className="media-grid">
          { o.media_paths.map(( p ) => {
            const url = media[ p ];
            if ( !url ) {
              return <div key={ p } className="tile"><div className="thumb placeholder">…</div></div>;
            }
            return (
              <div key={ p } className="tile">
                { /\.(mp4|mov|m4v)$/i.test( p )
                  ? <video className="thumb" src={ url } controls playsInline preload="metadata" />
                  : <a href={ url } target="_blank" rel="noreferrer"><img className="thumb" src={ url } alt="現場照片" /></a> }
              </div>
            );
          })}
        </div>
      )}

      { !cancelled && !o.master_cancelled_at && o.status !== 'completed' && o.lat != null && o.lng != null && (
        <a className="btn block" target="_blank" rel="noreferrer" href={ navUrl( o.lat, o.lng )}>Google 地圖導航</a>
      )}

      { canStart && (
        <button type="button" className="btn primary block" disabled={ busy }
          onClick={() => run( async () => START_TEXT[( await startWork( o.id )).outcome ])}>
          { busy ? '送出中…' : '開始施工' }
        </button>
      )}
      { o.status === 'in_progress' && (
        confirmDone ? (
          <div className="card">
            <label className="agree">
              <input type="checkbox" checked={ estimateOnly } onChange={( e ) => setEstimateOnly( e.target.checked )} />
              <span>只估價，未施工（到場報價，案主不接受）</span>
            </label>
            <label>{ estimateOnly ? '實收出車費（選填，只做紀錄）' : '實收施工費（選填，只做紀錄）' }</label>
            <input className="input" type="number" inputMode="numeric" min={ 0 } value={ amount }
              placeholder={ estimateOnly ? '例：500' : '例：1200' }
              onChange={( e ) => setAmount( e.target.value )} />
            <p className="muted small">
              { estimateOnly
                ? '出車費由你直接向案主收取，平台不經手；案主的 $300 一樣解除、不收。'
                : '施工費由你直接向案主收取，平台不經手。' }
            </p>
            <div className="pick-row">
              <button type="button" className="btn" disabled={ busy } onClick={() => setConfirmDone( false )}>返回</button>
              <button type="button" className="btn primary" disabled={ busy }
                onClick={() => run( async () => COMPLETE_TEXT[( await completeWork(
                  o.id, amount === '' ? null : Number( amount ), estimateOnly )).outcome ])}>
                { busy ? '送出中…' : estimateOnly ? '確定完工（只估價）' : '確定完工' }
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn primary block" onClick={() => setConfirmDone( true )}>完工</button>
        )
      )}
      { o.started_at && <div className="small muted">開始 { shortTime( o.started_at )}{ o.completed_at && `　完工 ${shortTime( o.completed_at )}` }</div> }
      { msg && <p className="small">{ msg }</p> }
      { !cancelled && <Link className="link-btn small" to={ `/offers/${o.id}` }>派單內容與「無法前往」</Link> }
    </section>
  );
}
