// 接單頁 /offers/:id（M-03、M-04、M-08）
// - 派給我、等待回應：看分類、行政區、時段、照片／影片、房屋資訊 → 調整施工時間、補充說明 → 接單或拒絕
//   接單時由 Edge Function 以 ORS 試排，排得進案主時段才算接單成功
// - 已接下：顯示地址與我的說明，可按「無法前往」（通知案主選擇）
// - 其他（逾時、已拒絕、已取消…）：顯示對應提示（防止重複接單）
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import InfoTip from '../../components/InfoTip';
import {
  acceptOffer, declineOffer, OUTCOME_TEXT, reportUnable, type DeclineScope, type RespondOutcome, type RespondResult,
} from '../../lib/dispatch';
import { hhmm, propertyText, shortTime, slotText, taipeiParts, type PropertyInfo } from '../../lib/format';
import { signedUrls } from '../../lib/media';
import { CONTACT_HINT, hasContact, recordHints } from '../../lib/hints';
import { intakeLines } from '../../lib/intake';
import { MASTER_NOTE_MAX, OFFER_SLOT_NOTE_TIP } from '../../lib/notes';
import { useCategories } from '../../lib/refData';
import { supabase } from '../../lib/supabase';

interface Order {
  id: string;
  category: string;
  description: string | null;
  intake_answers: Record<string, string> | null;
  district: string;
  address: string;
  lat: number | null;
  lng: number | null;
  property_info: PropertyInfo;
  media_paths: string[];
  slot_start: string;
  slot_end: string;
  slot_note: string | null;
  customer_note: string | null;
  default_duration: number | null;
  estimated_duration: number | null;
  master_note: string | null;
  status: string;
  assigned_master_id: string | null;
  master_cancelled_at: string | null;
  master_cancel_reason: string | null;
  eta: string | null;
}

const ACCEPTED_STATUSES = [ 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress', 'completed' ];

export default function OfferPage() {
  const { id } = useParams();
  const { me } = useAuth();
  const categories = useCategories();
  const [ order, setOrder ] = useState<Order | null>();
  const [ state, setState ] = useState<string>();
  const [ deadline, setDeadline ] = useState<string | null>( null );
  const [ media, setMedia ] = useState<Record<string, string>>({});
  const [ loadError, setLoadError ] = useState<string>();

  const [ duration, setDuration ] = useState<number>();
  const [ note, setNote ] = useState( '' );
  const [ contactShown, setContactShown ] = useState( false ); // 補充說明曾跳出聯絡方式提示
  const [ busy, setBusy ] = useState( false );
  const [ result, setResult ] = useState<RespondResult>();
  const [ actionError, setActionError ] = useState<string>();
  const [ confirmDecline, setConfirmDecline ] = useState( false );
  const [ unableReason, setUnableReason ] = useState( '' );
  const [ unableOpen, setUnableOpen ] = useState( false );

  const load = useCallback( async () => {
    try {
      const [ o, s, d ] = await Promise.all([
        supabase.from( 'orders' ).select(
          'id, category, description, district, address, lat, lng, property_info, media_paths, slot_start, slot_end, ' +
          'slot_note, customer_note, intake_answers, ' +
          'default_duration, estimated_duration, master_note, status, assigned_master_id, master_cancelled_at, master_cancel_reason, ' +
          'eta',
        ).eq( 'id', id! ).maybeSingle(),
        supabase.rpc( 'my_offer_state', { p_order_id: id }),
        supabase.from( 'dispatch_offers' ).select( 'deadline_at, response, decline_scope, close_note' )
          .eq( 'order_id', id! ).eq( 'master_id', me.id ).maybeSingle(),
      ]);
      if ( o.error && o.error.code !== '22P02' ) {
        throw new Error( o.error.message );
      }
      if ( s.error && s.error.code !== '22P02' ) {
        throw new Error( s.error.message );
      }
      if ( d.error && d.error.code !== '22P02' ) {
        throw new Error( d.error.message );
      }
      const rematched = d.data?.response === 'declined' && d.data.decline_scope === 'order'
        && d.data.close_note === '師傅無法前往';
      const row = rematched ? null : ( o.data as unknown as Order ) ?? null;
      setOrder( row );
      setState( s.data as string );
      setDeadline( d.data?.deadline_at ?? null );
      if ( row ) {
        setDuration(( cur ) => cur ?? row.estimated_duration ?? row.default_duration ?? 60 );
        const urls = await signedUrls( row.media_paths );
        setMedia( urls );
      }
    } catch ( e ) {
      setLoadError( e instanceof Error ? e.message : String( e ));
    }
  }, [ id, me.id ]);
  // 用 setTimeout 讓第一次載入在 effect 之後才開始（避免在 effect 內同步 setState）
  useEffect(() => {
    const t = setTimeout( load, 0 );
    return () => clearTimeout( t );
  }, [ load ]);

  if ( loadError ) {
    return (
      <div className="page">
        <h2>載入失敗</h2>
        <p className="muted">{ loadError }</p>
        <button className="btn" onClick={() => {
          setLoadError( undefined );
          load();
        }}>重新載入</button>
      </div>
    );
  }
  if ( order === undefined ) {
    return <div className="center muted">載入中…</div>;
  }
  if ( order === null ) {
    return (
      <div className="page">
        <h2>找不到這張單</h2>
        <p className="muted">{ OUTCOME_TEXT.not_offered }</p>
        <Link to="/master">回師傅專區</Link>
      </div>
    );
  }

  const catName = categories.data?.find(( c ) => c.code === order.category )?.name ?? order.category;
  const mine = order.assigned_master_id === me.id && ACCEPTED_STATUSES.includes( order.status );
  const deciding = !mine && state === 'ok';
  const def = order.default_duration ?? 60;

  async function accept() {
    if ( !duration ) {
      return;
    }
    setBusy( true );
    setActionError( undefined );
    try {
      const r = await acceptOffer( order!.id, duration, note );
      setResult( r );
      if ( r.outcome === 'accepted' && contactShown ) {
        void recordHints( order!.id, [{ kind: 'contact', field: 'master_note', still_present: hasContact( note )}]);
      }
      if ( r.outcome !== 'need_shorten' && r.outcome !== 'ors_error' ) {
        await load();
      }
    } catch ( e ) {
      setActionError( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  async function decline( scope: DeclineScope ) {
    setBusy( true );
    setActionError( undefined );
    try {
      const r = await declineOffer( order!.id, scope );
      setResult( r );
      setConfirmDecline( false );
      await load();
    } catch ( e ) {
      setActionError( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  async function unable() {
    setBusy( true );
    setActionError( undefined );
    try {
      const r = await reportUnable( order!.id, unableReason );
      if ( r.outcome !== 'recorded' ) {
        throw new Error( '這張單目前不能回報無法前往' );
      }
      setUnableOpen( false );
      await load();
    } catch ( e ) {
      setActionError( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  // 結果提示：剛剛按的結果優先；沒按過就看目前狀態
  const outcome: RespondOutcome | undefined =
    result?.outcome ?? ( mine ? undefined : state && state !== 'ok' ? ( state === 'accepted' ? 'cancelled' : ( state as RespondOutcome )) : undefined );
  const tentative = result?.tentative?.find(( t ) => t.order_id === order.id );

  return (
    <div className={ deciding ? 'page with-footer' : 'page' }>
      <Link to="/master" className="link-btn">‹ 師傅專區</Link>
      <h1>{ mine ? '已接的單' : deciding ? '新派單' : '派單' }</h1>

      { outcome && (
        <p className={ outcome === 'accepted' || outcome === 'already_accepted' ? 'notice ok' : 'notice' }>
          { OUTCOME_TEXT[ outcome ]}
          { outcome === 'need_shorten' && ` 分類預設是 ${def} 分鐘。` }
          { tentative && <><br />暫定 { tentative.arrival } 左右抵達（前一晚可能重排，但一定在案主時段內）。</> }
        </p>
      )}
      { deciding && deadline && <p className="warn-text small">請在 { shortTime( deadline )} 前回覆，逾時會改派給其他師傅。</p> }

      <section className="summary">
        <Row label="項目" value={ catName } />
        { intakeLines( order.intake_answers ).map(( t ) => <Row key={ t } label="" value={ t } /> )}
        { order.description && <Row label="問題描述" value={ order.description } /> }
        <Row label="時段" value={ slotText( order.slot_start, order.slot_end )} strong />
        { order.slot_note && (
          <div className="summary-row">
            <span className="muted">時段備註</span>
            <span>
              { order.slot_note }
              <InfoTip label="時段備註怎麼安排">
                { OFFER_SLOT_NOTE_TIP.map(( t ) => <span key={ t } className="tip-line">{ t }</span> )}
              </InfoTip>
            </span>
          </div>
        )}
        <Row label={ mine ? '地址' : '行政區' } value={ mine ? order.address : `${order.district}（接單後顯示完整地址）` } />
        <Row label="房屋" value={ propertyText( order.property_info )} />
        { mine && order.eta && <Row label="預計抵達" value={ hhmm( order.eta )} strong /> }
        { mine && <Row label="施工時間" value={ `${order.estimated_duration ?? def} 分鐘` } /> }
        { mine && order.master_note && <Row label="我的說明" value={ order.master_note } /> }
        { mine && order.customer_note && <Row label="案主補充" value={ order.customer_note } /> }
      </section>

      { mine && (
        <Link className="btn block" to={ `/master/route?date=${taipeiParts( order.slot_start ).date}` }>
          當日路線（開始施工、完工）
        </Link>
      )}
      { mine && order.lat != null && (
        <a className="btn block" target="_blank" rel="noreferrer"
          href={ `https://www.google.com/maps/dir/?api=1&destination=${order.lat},${order.lng}` }>
          Google 地圖導航
        </a>
      )}

      { order.media_paths.length > 0 && (
        <section className="field">
          <label>照片／影片</label>
          <div className="media-grid">
            { order.media_paths.map(( p ) => {
              const url = media[ p ];
              const isVideo = /\.(mp4|mov|m4v)$/i.test( p );
              if ( !url ) {
                return <div key={ p } className="tile"><div className="thumb placeholder">…</div></div>;
              }
              return (
                <div key={ p } className="tile">
                  { isVideo ? (
                    <video className="thumb" src={ url } controls playsInline preload="metadata" />
                  ) : (
                    <a href={ url } target="_blank" rel="noreferrer"><img className="thumb" src={ url } alt="現場照片" /></a>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      { deciding && (
        <>
          <section className="field">
            <label>預估施工時間（分鐘）</label>
            <p className="muted small" style={{ margin: 0 }}>
              分類預設 { def } 分鐘。看完照片覺得要更久就調長，描述有多項問題時也記得調長；調長後若排不進案主時段，會請你縮短或拒絕。
            </p>
            <div className="stepper">
              <button type="button" className="btn" onClick={() => setDuration(( d ) => Math.max( 10, ( d ?? def ) - 15 ))}>−15</button>
              <input className="input" type="number" inputMode="numeric" min={ 10 } max={ 600 } value={ duration ?? '' }
                onChange={( e ) => setDuration( e.target.value ? Number( e.target.value ) : undefined )} />
              <button type="button" className="btn" onClick={() => setDuration(( d ) => Math.min( 600, ( d ?? def ) + 15 ))}>＋15</button>
            </div>
          </section>
          <section className="field">
            <label>補充說明（選填，會傳給案主）</label>
            <textarea className="input" rows={ 2 } maxLength={ MASTER_NOTE_MAX } value={ note }
              placeholder="例：請問熱水器型號？附近有沒有車位？"
              onChange={( e ) => {
                setNote( e.target.value );
                if ( hasContact( e.target.value )) {
                  setContactShown( true );
                }
              }} />
            { hasContact( note ) && <p className="notice small">{ CONTACT_HINT }</p> }
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              有問題要問案主可以寫在這裡，會隨「已接單」通知送給案主，案主可在前一晚 21:00 前用補充資訊回覆（只有一輪）。
              接單後不能修改，限 { MASTER_NOTE_MAX } 字。
            </p>
          </section>
        </>
      )}

      { mine && (
        <section className="field">
          { order.master_cancelled_at ? (
            <p className="notice">
              已回報無法前往（{ shortTime( order.master_cancelled_at )}）：{ order.master_cancel_reason }
              <br />平台會聯繫案主處理。
            </p>
          ) : unableOpen ? (
            <div className="card">
              <label>無法前往的原因</label>
              <textarea className="input" rows={ 2 } value={ unableReason } onChange={( e ) => setUnableReason( e.target.value )} />
              <p className="muted small">不論原因都會留下紀錄；請盡早回報，讓平台有時間通知案主。</p>
              <div className="pick-row">
                <button type="button" className="btn" onClick={() => setUnableOpen( false )}>返回</button>
                <button type="button" className="btn danger" disabled={ busy || !unableReason.trim()} onClick={ unable }>
                  { busy ? '送出中…' : '確定回報' }
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn block danger-outline" onClick={() => setUnableOpen( true )}>
              無法前往
            </button>
          )}
        </section>
      )}

      { actionError && <p className="field-error">{ actionError }</p> }

      { deciding && (
        <footer className="footer-bar">
          { confirmDecline ? (
            // 拒絕分兩種：這個時段不行 → 案主改時段後可能再派給你；不接這張單 → 不會再派給你
            <div className="decline-pick">
              <p className="small muted">拒絕的原因</p>
              <div className="pick-row" style={{ marginTop: 0 }}>
                <button type="button" className="btn" onClick={() => decline( 'slot' )} disabled={ busy }>
                  這個時段不行
                  <span className="small muted">案主改時段後可能再派給你</span>
                </button>
                <button type="button" className="btn" onClick={() => decline( 'order' )} disabled={ busy }>
                  不接這張單
                  <span className="small muted">不會再派給你</span>
                </button>
              </div>
              <button type="button" className="link-btn" onClick={() => setConfirmDecline( false )} disabled={ busy }>
                返回
              </button>
            </div>
          ) : (
            <div className="pick-row" style={{ marginTop: 0, maxWidth: 528, margin: '0 auto' }}>
              <button type="button" className="btn" onClick={() => setConfirmDecline( true )} disabled={ busy }>拒絕</button>
              <button type="button" className="btn primary" onClick={ accept } disabled={ busy || !duration }>
                { busy ? '確認路線中…' : '接單' }
              </button>
            </div>
          )}
        </footer>
      )}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value?: string; strong?: boolean }) {
  return (
    <div className="summary-row">
      <span className="muted">{ label }</span>
      <span className={ strong ? 'strong' : undefined }>{ value || '—' }</span>
    </div>
  );
}
