// 預約完成頁：/orders/:id
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { liff } from '../lib/auth';
import { supabase } from '../lib/supabase';

interface OrderRow {
  id: string;
  address: string;
  slot_start: string;
  slot_end: string;
  status: string;
  payment_status: string;
  payment_ref: string | null;
}

const SLOT_NAME: Record<string, string> = { '09': '上午', '13': '下午', '18': '晚上' };
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

// timestamptz（UTC）→ 台北時間的「10/11（日）下午 13:00–17:00」
function slotText(start: string, end: string) {
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(iso)); // 2026-10-11, 13:00
  const [sd, st] = fmt(start).split(', ');
  const [, et] = fmt(end).split(', ');
  const [y, m, d] = sd.split('-').map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d}（${wd}）${SLOT_NAME[st.slice(0, 2)] ?? ''} ${st}–${et}`;
}

export default function OrderDone() {
  const { id } = useParams();
  // undefined：載入中；null：查無此單；物件：查到
  const [order, setOrder] = useState<OrderRow | null>();
  // 網路斷線或伺服器錯誤，和「查無此單」分開，避免案主以為訂單不見了
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('orders')
      .select('id, address, slot_start, slot_end, status, payment_status, payment_ref')
      .eq('id', id!)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        // 22P02：網址裡的編號不是合法 uuid，當作查無此單
        if (error && error.code !== '22P02') {
          setLoadError(true);
          return;
        }
        setOrder((data as OrderRow) ?? null);
      }, () => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const retry = () => {
    setLoadError(false);
    setOrder(undefined);
    setReloadKey((k) => k + 1);
  };

  if (loadError)
    return (
      <div className="page">
        <h2>載入失敗</h2>
        <p className="muted">可能是網路不穩，您的預約不受影響，請稍後再試。</p>
        <button className="btn" onClick={retry}>重新載入</button>
      </div>
    );
  if (order === undefined) return <div className="center muted">載入中…</div>;
  if (order === null)
    return (
      <div className="page">
        <h2>找不到這筆訂單</h2>
        <Link to="/">回首頁</Link>
      </div>
    );

  return (
    <div className="page">
      <div className="done-icon">✓</div>
      <h1 className="center-text">預約已送出</h1>
      <p className="center-text muted">系統正在為您媒合師傅，師傅接單後會用 LINE 通知您。</p>

      <section className="summary">
        <div className="summary-row">
          <span className="muted">預約時段</span>
          <span className="strong">{slotText(order.slot_start, order.slot_end)}</span>
        </div>
        <div className="summary-row">
          <span className="muted">地址</span>
          <span>{order.address}</span>
        </div>
        <div className="summary-row">
          <span className="muted">預授權</span>
          <span>{order.payment_status === 'authorized' ? '$300 已完成（測試期間為模擬）' : '未完成'}</span>
        </div>
        <div className="summary-row">
          <span className="muted">訂單編號</span>
          <span className="small">{order.id.slice(0, 8).toUpperCase()}</span>
        </div>
      </section>

      <p className="muted small">確切抵達時間會在預約日前一晚 21:00 後通知您。預約日前一晚 21:00 前取消免費。</p>

      {liff.isInClient() ? (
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
