// 預約完成頁／預約內容：/orders/:id
// 已排程後顯示預計抵達時間（C-07）、完工後顯示預授權已解除（C-09；只估價，未施工另有文字）、可取消（C-08）
// 補充資訊（C-11）：給師傅的現場資訊、回覆師傅的問題；頁面下方有 $300 的常見問題（C-05）
// 評價（C-12）：完工後評價表單在頁面最上面展開，不想填照樣看得到預約內容；回報問題（C-13）在預約內容下方
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { PreauthFaq } from '../components/PreauthInfo';
import ReviewForm, { ReviewDone } from '../components/ReviewForm';
import { feedbackState, type FeedbackState } from '../lib/feedback';
import { liff } from '../lib/auth';
import { hhmm, slotText, taipeiParts } from '../lib/format';
import { CONTACT_HINT, hasContact, recordHints } from '../lib/hints';
import { CUSTOMER_NOTE_MAX } from '../lib/notes';
import { supabase } from '../lib/supabase';

interface OrderRow {
  id: string;
  customer_id: string;
  address: string;
  slot_start: string;
  slot_end: string;
  status: string;
  payment_status: string;
  payment_ref: string | null;
  needs_reschedule_at: string | null;
  unable_pending_event_id: number | null;
  cancel_reason: string | null;
  eta: string | null;
  cancel_fee: number | null;
  slot_note: string | null;
  master_note: string | null;
  customer_note: string | null;
  estimate_only: boolean;
}

const STATUS_TITLE: Record<string, string> = {
  pending_dispatch: '預約已送出',
  dispatched: '預約已送出',
  accepted: '已有師傅接單',
  scheduled: '已排定抵達時間',
  departed: '師傅已出發',
  arrived: '師傅已抵達',
  in_progress: '施工中',
  cancelled: '預約已取消',
  completed: '已完工',
  estimate_only: '已估價，未施工',
};
const STATUS_TEXT: Record<string, string> = {
  pending_dispatch: '系統正在為您媒合師傅，師傅接單後會用 LINE 通知您。',
  dispatched: '系統正在為您媒合師傅，師傅接單後會用 LINE 通知您。',
  accepted: '師傅會在您選的時段內抵達，確切時間會在前一晚 21:00 後通知您。',
  in_progress: '師傅施工中。',
  completed: '施工費請直接支付給師傅；預授權已取消，額度釋放時間依發卡銀行而定。',
  estimate_only: '師傅已到場估價，這次未施工。出車費請直接支付給師傅；預授權已取消，額度釋放時間依發卡銀行而定。',
  cancelled: '這筆預約已取消。',
};
const CANCELLABLE = [ 'pending_dispatch', 'dispatched', 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress' ];
const PAYMENT_TEXT: Record<string, string> = {
  unauthorized: '未完成',
  authorized: '$300 已完成（測試期間為模擬）',
  voided: '已解除，未收任何費用',
  captured: '已收取 $300（取消費）',
  settled: '已解除（完工）',
};

export default function OrderDone() {
  const { id } = useParams();
  const { me } = useAuth();
  // undefined：載入中；null：查無此單；物件：查到
  const [ order, setOrder ] = useState<OrderRow | null>();
  // 網路斷線或伺服器錯誤，和「查無此單」分開，避免案主以為訂單不見了
  const [ loadError, setLoadError ] = useState( false );
  const [ reloadKey, setReloadKey ] = useState( 0 );
  const [ feedback, setFeedback ] = useState<FeedbackState | null>();
  const [ justReviewed, setJustReviewed ] = useState( false );

  // 評價與回報的狀態：只有完工或取消的單才有；讀不到就不顯示，不影響預約內容
  const loadFeedback = useCallback(() => {
    feedbackState( id! ).then( setFeedback, () => setFeedback( null ));
  }, [ id ]);
  const finished = order?.status === 'completed' || order?.status === 'cancelled';
  useEffect(() => {
    if ( !finished ) {
      return;
    }
    const t = setTimeout( loadFeedback, 0 );
    return () => clearTimeout( t );
  }, [ finished, loadFeedback ]);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from( 'orders' )
      // 欄位清單寫成同一個字串，supabase-js 才推得出型別
      .select( 'id, customer_id, address, slot_start, slot_end, status, payment_status, payment_ref, needs_reschedule_at, unable_pending_event_id, cancel_reason, eta, cancel_fee, slot_note, master_note, customer_note, estimate_only' )
      .eq( 'id', id! )
      .maybeSingle()
      .then(({ data, error }) => {
        if ( cancelled ) {
          return;
        }
        // 22P02：網址裡的編號不是合法 uuid，當作查無此單
        if ( error && error.code !== '22P02' ) {
          setLoadError( true );
          return;
        }
        setOrder(( data as OrderRow ) ?? null );
      }, () => {
        if ( !cancelled ) {
          setLoadError( true );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ id, reloadKey ]);

  const retry = () => {
    setLoadError( false );
    setOrder( undefined );
    setReloadKey(( k ) => k + 1 );
  };

  if ( loadError ) {
    return (
      <div className="page">
        <h2>載入失敗</h2>
        <p className="muted">可能是網路不穩，您的預約不受影響，請稍後再試。</p>
        <button className="btn" onClick={ retry }>重新載入</button>
      </div>
    );
  }
  if ( order === undefined ) {
    return <div className="center muted">載入中…</div>;
  }
  if ( order === null ) {
    return (
      <div className="page">
        <h2>找不到這筆訂單</h2>
        <Link to="/">回首頁</Link>
      </div>
    );
  }

  // 只估價，未施工（M-07）：狀態一樣是 completed，標題、說明、預授權欄改用只估價的文字
  const statusKey = order.status === 'completed' && order.estimate_only ? 'estimate_only' : order.status;
  const paymentText = order.payment_status === 'settled' && order.estimate_only
    ? '已解除（只估價）'
    : PAYMENT_TEXT[ order.payment_status ] ?? order.payment_status;
  const unablePending = order.customer_id === me.id && order.unable_pending_event_id != null &&
    ( order.status === 'accepted' || order.status === 'scheduled' );

  return (
    <div className="page">
      { feedback?.review === 'open' && (
        <ReviewForm orderId={ order.id } state={ feedback } onDone={() => {
          setJustReviewed( true );
          loadFeedback();
        }} />
      )}
      { feedback?.review === 'done' && <ReviewDone state={ feedback } justSent={ justReviewed } /> }
      { unablePending ? (
        <>
          <h1 className="center-text">等待您選擇</h1>
          <p className="center-text muted">師傅臨時無法前往</p>
          <div className="pick-row">
            <Link className="btn" to={ `/orders/${order.id}/unable/withdraw` }>撤單</Link>
            <Link className="btn primary" to={ `/orders/${order.id}/unable/rematch` }>繼續媒合</Link>
          </div>
        </>
      ) : order.needs_reschedule_at && order.status === 'pending_dispatch' ? (
        <>
          <h1 className="center-text">請改選時段</h1>
          <p className="center-text muted">您選的時段目前沒有師傅排得進去，請改時段或取消（不收費）。</p>
          <Link className="btn primary block" to={ `/orders/${order.id}/reschedule` }>改時段或取消</Link>
        </>
      ) : (
        <>
          <div className="done-icon">{ order.status === 'cancelled' ? '✕' : '✓' }</div>
          <h1 className="center-text">{ STATUS_TITLE[ statusKey ] ?? '預約已送出' }</h1>
          { order.eta && order.status !== 'cancelled' && order.status !== 'completed' ? (
            <p className="center-text">
              師傅<strong>預計 { hhmm( order.eta )} 左右</strong>抵達
              <br /><span className="muted small">保證在您選的時段內；實際時間可能因前一站施工或路況前後調整。</span>
            </p>
          ) : (
            <p className="center-text muted">{ STATUS_TEXT[ statusKey ] ?? '' }</p>
          )}
        </>
      )}

      <section className="summary">
        <div className="summary-row">
          <span className="muted">預約時段</span>
          <span className="strong">{ slotText( order.slot_start, order.slot_end )}</span>
        </div>
        { order.slot_note && (
          <div className="summary-row">
            <span className="muted">時段備註</span>
            <span>{ order.slot_note }<span className="muted small">（僅供師傅參考，抵達仍以時段為準）</span></span>
          </div>
        )}
        <div className="summary-row">
          <span className="muted">地址</span>
          <span>{ order.address }</span>
        </div>
        { order.status === 'cancelled' && order.cancel_reason && (
          <div className="summary-row">
            <span className="muted">取消原因</span>
            <span>{ order.cancel_reason }</span>
          </div>
        )}
        <div className="summary-row">
          <span className="muted">預授權</span>
          <span>{ paymentText }</span>
        </div>
        <div className="summary-row">
          <span className="muted">訂單編號</span>
          <span className="small">{ order.id.slice( 0, 8 ).toUpperCase()}</span>
        </div>
      </section>

      { !unablePending && ACCEPTED.includes( order.status ) && order.master_note && (
        <div className="info-box">
          <strong>師傅的補充說明</strong>
          <br />{ order.master_note }
        </div>
      )}
      { !unablePending && CANCELLABLE.includes( order.status ) && (
        <CustomerNote orderId={ order.id } initial={ order.customer_note }
          askedByMaster={ Boolean( order.master_note )} />
      )}

      { order.status === 'cancelled' && order.cancel_fee != null && order.cancel_fee > 0 && (
        <p className="small">已收取 ${ order.cancel_fee } 出車費（測試期間為模擬）。</p>
      )}
      { feedback?.dispute?.role === 'customer' && <ReportEntry orderId={ order.id } state={ feedback } /> }
      { !unablePending && CANCELLABLE.includes( order.status ) && (
        <p className="muted small">
          確切抵達時間會在預約日前一晚 21:00 後通知您。預約日前一晚 21:00 前取消免費；師傅接單後，21:00 後取消會收取 $300 出車費。
        </p>
      )}
      { !unablePending && CANCELLABLE.includes( order.status ) && !order.needs_reschedule_at && (
        <Link className="btn block danger-outline" to={ `/orders/${order.id}/cancel` }>取消預約</Link>
      )}

      { liff.isInClient() ? (
        <button type="button" className="btn primary block" onClick={() => liff.closeWindow()}>
          完成
        </button>
      ) : (
        <Link className="btn primary block" to="/">
          回首頁
        </Link>
      )}

      <PreauthFaq />
    </div>
  );
}

// 回報問題入口（C-13）：完工後 14 天內；取消且被收 $300 的單從取消時間起算 14 天
function ReportEntry({ orderId, state }: { orderId: string; state: FeedbackState }) {
  const w = state.dispute!;
  const u = taipeiParts( w.until );
  const until = `${u.m}/${u.d}`;
  return (
    <section className="field">
      <Link className="btn block" to={ `/orders/${orderId}/report` }>回報問題</Link>
      <p className="muted small" style={{ margin: '4px 0 0' }}>
        { w.kind === 'cancelled'
          ? '師傅沒來、遲到很久，或對收取 $300 有疑問，'
          : '施工後發現問題、費用有疑問，' }
        { until } 前都可以回報，平台會以 LINE 官方帳號跟您聯繫。
        { state.my_disputes.length > 0 && <>您已回報 { state.my_disputes.length } 次。</> }
      </p>
    </section>
  );
}

const ACCEPTED = [ 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress' ];

// 補充資訊（C-11）：存在 orders.customer_note，只保留最新一則；師傅在路線頁即時看到，不推播
// 前一晚 21:00 前填的會附在師傅的明日路線推播
function CustomerNote({ orderId, initial, askedByMaster }: {
  orderId: string; initial: string | null; askedByMaster: boolean;
}) {
  const [ saved, setSaved ] = useState( initial ?? '' );
  const [ text, setText ] = useState( initial ?? '' );
  const [ busy, setBusy ] = useState( false );
  const [ msg, setMsg ] = useState<string>();
  const [ contactShown, setContactShown ] = useState( false ); // 曾跳出聯絡方式提示

  async function save() {
    setBusy( true );
    setMsg( undefined );
    const value = text.trim();
    const { data, error } = await supabase.from( 'orders' ).update({ customer_note: value || null })
      .eq( 'id', orderId ).select( 'customer_note' ).maybeSingle();
    setBusy( false );
    if ( error || !data ) {
      setMsg( '儲存失敗，請稍後再試' );
      return;
    }
    if ( contactShown ) {
      void recordHints( orderId, [{ kind: 'contact', field: 'customer_note', still_present: hasContact( value )}]);
      setContactShown( false );
    }
    setSaved( value );
    setText( value );
    setMsg( '已儲存，師傅在路線頁看得到。' );
  }

  return (
    <section className="field">
      <label htmlFor="customer-note">補充資訊給師傅 <span className="muted small">（選填）</span></label>
      <textarea id="customer-note" className="input" rows={ 2 } maxLength={ CUSTOMER_NOTE_MAX } value={ text }
        placeholder={ askedByMaster ? '回覆師傅的問題，例：熱水器型號是 XX-123' : '例：請按 5 樓、管理室代收' }
        onChange={( e ) => {
          setText( e.target.value );
          setMsg( undefined );
          if ( hasContact( e.target.value )) {
            setContactShown( true );
          }
        }} />
      { hasContact( text ) && <p className="notice small">{ CONTACT_HINT }</p> }
      <p className="muted small" style={{ margin: '4px 0 0' }}>
        { askedByMaster && <>請在<strong>預約日前一晚 21:00 前</strong>回覆師傅的問題。</> }
        前一晚 21:00 前填的會附在師傅的明日路線通知，之後填的師傅在路線頁看得到。只保留最新一則，限 { CUSTOMER_NOTE_MAX } 字。
      </p>
      <button type="button" className="btn block" disabled={ busy || text.trim() === saved } onClick={ save }>
        { busy ? '儲存中…' : '儲存補充資訊' }
      </button>
      { msg && <p className="small">{ msg }</p> }
    </section>
  );
}
