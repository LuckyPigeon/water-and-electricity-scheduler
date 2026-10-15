// 預約完成頁：/orders/:id
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { liff } from '../lib/auth';
import { shortTime, slotText } from '../lib/format';
import { supabase } from '../lib/supabase';

interface OrderRow {
  id: string;
  address: string;
  slot_start: string;
  slot_end: string;
  status: string;
  payment_status: string;
  payment_ref: string | null;
  needs_reschedule_at: string | null;
  no_master_until: string | null;
}

const STATUS_TITLE: Record<string, string> = {
  pending_dispatch: '預約已送出',
  dispatched: '預約已送出',
  accepted: '已有師傅接單',
  scheduled: '已排定抵達時間',
  cancelled: '預約已取消',
  completed: '已完工',
};
const STATUS_TEXT: Record<string, string> = {
  pending_dispatch: '系統正在為您媒合師傅，師傅接單後會用 LINE 通知您。',
  dispatched: '系統正在為您媒合師傅，師傅接單後會用 LINE 通知您。',
  accepted: '師傅會在您選的時段內抵達，確切時間會在前一晚 21:00 後通知您。',
  cancelled: '這筆預約已取消。',
};
const PAYMENT_TEXT: Record<string, string> = {
  unauthorized: '未完成',
  authorized: '$300 已完成（測試期間為模擬）',
  voided: '已解除，未收任何費用',
  captured: '已收取 $300',
  settled: '已解除',
};

export default function OrderDone() {
  const { id } = useParams();
  // undefined：載入中；null：查無此單；物件：查到
  const [ order, setOrder ] = useState<OrderRow | null>();
  // 網路斷線或伺服器錯誤，和「查無此單」分開，避免案主以為訂單不見了
  const [ loadError, setLoadError ] = useState( false );
  const [ reloadKey, setReloadKey ] = useState( 0 );

  useEffect(() => {
    let cancelled = false;
    supabase
      .from( 'orders' )
      .select( 'id, address, slot_start, slot_end, status, payment_status, payment_ref, needs_reschedule_at, no_master_until' )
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

  return (
    <div className="page">
      { order.no_master_until ? (
        <>
          <h1 className="center-text">平台正在協助安排</h1>
          <p className="center-text muted">
            目前沒有師傅能接這筆預約。{ shortTime( order.no_master_until )} 前仍無法安排，系統會自動取消，不收任何費用。
          </p>
          <Link className="btn block" to={ `/orders/${order.id}/reschedule` }>查看或取消</Link>
        </>
      ) : order.needs_reschedule_at ? (
        <>
          <h1 className="center-text">請改選時段</h1>
          <p className="center-text muted">您選的時段目前沒有師傅排得進去，請改時段或取消（不收費）。</p>
          <Link className="btn primary block" to={ `/orders/${order.id}/reschedule` }>改時段或取消</Link>
        </>
      ) : (
        <>
          <div className="done-icon">{ order.status === 'cancelled' ? '✕' : '✓' }</div>
          <h1 className="center-text">{ STATUS_TITLE[ order.status ] ?? '預約已送出' }</h1>
          <p className="center-text muted">{ STATUS_TEXT[ order.status ] ?? '' }</p>
        </>
      )}

      <section className="summary">
        <div className="summary-row">
          <span className="muted">預約時段</span>
          <span className="strong">{ slotText( order.slot_start, order.slot_end )}</span>
        </div>
        <div className="summary-row">
          <span className="muted">地址</span>
          <span>{ order.address }</span>
        </div>
        <div className="summary-row">
          <span className="muted">預授權</span>
          <span>{ PAYMENT_TEXT[ order.payment_status ] ?? order.payment_status }</span>
        </div>
        <div className="summary-row">
          <span className="muted">訂單編號</span>
          <span className="small">{ order.id.slice( 0, 8 ).toUpperCase()}</span>
        </div>
      </section>

      <p className="muted small">確切抵達時間會在預約日前一晚 21:00 後通知您。預約日前一晚 21:00 前取消免費。</p>

      { liff.isInClient() ? (
        <button type="button" className="btn primary block" onClick={() => liff.closeWindow()}>
          完成
        </button>
      ) : (
        <Link className="btn primary block" to="/">
          回首頁
        </Link>
      )}
    </div>
  );
}
