// 案主取消預約 /orders/:id/cancel（C-08）
// - 取消原因必選
// - 費用：只有師傅已接單、且已過預約日前一晚 21:00 才收 $300；其他一律免費（立即解除預授權）
// - 收費時明確比較「取消將收取 $300，正常完工只需支付媒合完成費 $X」
// - 頁面停留期間過了 21:00：送出時伺服器重新計算，金額不同就請案主重新確認（不會默默收錢）
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { shortTime, slotText } from '../lib/format';
import { CANCEL_REASONS, cancelOrder, myCancelQuote, type CancelQuote } from '../lib/route';
import { supabase } from '../lib/supabase';

interface Order {
  id: string;
  slot_start: string;
  slot_end: string;
  status: string;
  address: string;
}

export default function CancelOrder() {
  const { id } = useParams();
  const [ order, setOrder ] = useState<Order | null>();
  const [ quote, setQuote ] = useState<CancelQuote>();
  const [ reason, setReason ] = useState<string>();
  const [ other, setOther ] = useState( '' );
  const [ busy, setBusy ] = useState( false );
  const [ error, setError ] = useState<string>();
  const [ done, setDone ] = useState<{ fee: number }>();

  const load = useCallback( async () => {
    const o = await supabase.from( 'orders' ).select( 'id, slot_start, slot_end, status, address' ).eq( 'id', id! ).maybeSingle();
    if ( o.error && o.error.code !== '22P02' ) {
      return setError( '載入失敗，請稍後再試' );
    }
    setOrder(( o.data as Order ) ?? null );
    if ( o.data ) {
      setQuote( await myCancelQuote( id! ));
    }
  }, [ id ]);
  useEffect(() => {
    const t = setTimeout(() => {
      load().catch(( e: Error ) => setError( e.message ));
    }, 0 );
    return () => clearTimeout( t );
  }, [ load ]);

  if ( order === undefined && !error ) {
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
  if ( done ) {
    return (
      <div className="page">
        <div className="done-icon">✓</div>
        <h1 className="center-text">已取消預約</h1>
        <p className="center-text muted">
          { done.fee > 0
            ? `已收取 $${done.fee} 出車費（測試期間為模擬，不會真的扣款）。`
            : '不收任何費用，預授權已解除（額度釋放時間依發卡銀行而定）。' }
        </p>
        <Link className="btn primary block" to={ `/orders/${id}` }>查看訂單</Link>
      </div>
    );
  }

  const reasonText = reason === '其他' ? other.trim() && `其他：${other.trim()}` : reason;

  async function submit() {
    if ( !quote || !reasonText ) {
      return;
    }
    setBusy( true );
    setError( undefined );
    try {
      const r = await cancelOrder( id!, reasonText, quote.fee );
      if ( r.outcome === 'cancelled' || r.outcome === 'already' ) {
        setDone({ fee: r.fee });
      } else if ( r.outcome === 'fee_changed' ) {
        setQuote( await myCancelQuote( id! ));
        setError( `剛剛已過免費取消時間，現在取消會收取 $${r.fee}，請重新確認。` );
      } else {
        setError( '這筆預約目前不能取消。' );
        await load();
      }
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  return (
    <div className="page">
      <Link to={ `/orders/${id}` } className="link-btn">‹ 預約內容</Link>
      <h1>取消預約</h1>
      { order && (
        <section className="summary">
          <div className="summary-row">
            <span className="muted">預約時段</span>
            <span className="strong">{ slotText( order.slot_start, order.slot_end )}</span>
          </div>
          <div className="summary-row">
            <span className="muted">地址</span>
            <span>{ order.address }</span>
          </div>
        </section>
      )}

      { quote && !quote.can_cancel && <p className="notice">這筆預約目前不能取消。</p> }

      { quote?.can_cancel && (
        <>
          { quote.fee > 0 ? (
            <div className="notice warn-box">
              <strong>取消將收取 ${ quote.fee }</strong>，正常完工只需支付媒合完成費 ${ quote.platform_fee }。
              <br />
              <span className="small">
                已有師傅接單，且已過預約日前一晚 { shortTime( quote.free_until )}，取消會收取 ${ quote.fee } 出車費（從預授權扣款）。
              </span>
            </div>
          ) : (
            <div className="notice ok">
              現在取消<strong>免費</strong>，預授權會立即解除。
              { quote.has_master && (
                <><br /><span className="small">{ shortTime( quote.free_until )} 後取消會收取 ${ quote.cancel_fee } 出車費。</span></>
              )}
            </div>
          )}

          <section className="field">
            <label>取消原因（必選）</label>
            <div className="chips" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
              { CANCEL_REASONS.map(( r ) => (
                <button key={ r } type="button" className={ reason === r ? 'chip selected' : 'chip' } onClick={() => setReason( r )}>
                  { r }
                </button>
              ))}
            </div>
            { reason === '其他' && (
              <input className="input" value={ other } maxLength={ 100 } placeholder="請簡單說明"
                onChange={( e ) => setOther( e.target.value )} />
            )}
          </section>

          { error && <p className="field-error">{ error }</p> }
          <button type="button" className={ quote.fee > 0 ? 'btn danger block' : 'btn primary block' }
            disabled={ busy || !reasonText } onClick={ submit }>
            { busy ? '送出中…' : quote.fee > 0 ? `確定取消（收取 $${quote.fee}）` : '確定取消（免費）' }
          </button>
          <Link className="btn block" to={ `/orders/${id}` }>不取消</Link>
        </>
      )}
      { error && !quote?.can_cancel && <p className="err">{ error }</p> }
    </div>
  );
}
