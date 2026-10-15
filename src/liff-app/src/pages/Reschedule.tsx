// 案主改時段或撤單 /orders/:id/reschedule（C-17）
// 所有候選師傅都排不進、或隔天單到 21:00 還沒人接時，系統推播這頁的連結。
// - 改時段：照一般下單規則，且只能選在原預授權有效期限內；沿用原預授權；改完重新派單
//   拒絕或逾時過這張單的師傅不算空檔（換時段可以再派的「這個時段不行」除外）
// - 改時段也沒有師傅能接（no_master_until）：平台協助安排中，到期自動取消；案主可以先取消
// - 撤單：不收費，立即解除預授權
// - 一直沒回應：原時段開始前系統自動撤單
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import SlotPicker, { type PickedSlot } from '../components/SlotPicker';
import { kickDispatch } from '../lib/dispatch';
import { shortTime, slotText, taipeiParts } from '../lib/format';
import { supabase } from '../lib/supabase';

interface Order {
  id: string;
  category: string;
  district: string;
  lat: number;
  lng: number;
  slot_start: string;
  slot_end: string;
  status: string;
  needs_reschedule_at: string | null;
  no_master_until: string | null;
}

const SLOT_CODE: Record<string, string> = { '09': 'morning', '13': 'afternoon', '18': 'evening' };

export default function Reschedule() {
  const { id } = useParams();
  const [ order, setOrder ] = useState<Order | null>();
  const [ lastDate, setLastDate ] = useState<string>();
  const [ slot, setSlot ] = useState<PickedSlot>();
  const [ busy, setBusy ] = useState( false );
  const [ error, setError ] = useState<string>();
  const [ done, setDone ] = useState<'rescheduled' | 'withdrawn'>();
  const [ confirmWithdraw, setConfirmWithdraw ] = useState( false );

  useEffect(() => {
    Promise.all([
      supabase.from( 'orders' )
        .select( 'id, category, district, lat, lng, slot_start, slot_end, status, needs_reschedule_at, no_master_until' )
        .eq( 'id', id! ).maybeSingle(),
      supabase.rpc( 'preauth_last_date', { p_order_id: id }),
    ]).then(([ o, d ]) => {
      if ( o.error && o.error.code !== '22P02' ) {
        return setError( '載入失敗，請稍後再試' );
      }
      setOrder(( o.data as Order ) ?? null );
      setLastDate(( d.data as string ) ?? undefined );
    });
  }, [ id ]);

  if ( error && order === undefined ) {
    return <div className="page"><p className="err">{ error }</p></div>;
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

  if ( done ) {
    return (
      <div className="page">
        <div className="done-icon">✓</div>
        <h1 className="center-text">{ done === 'rescheduled' ? '已改時段' : '已取消預約' }</h1>
        <p className="center-text muted">
          { done === 'rescheduled'
            ? `新時段：${slot ? slotText( slot.start, slot.end ) : ''}。系統正在重新為您媒合師傅，師傅接單後會用 LINE 通知您。`
            : '不收任何費用，預授權已解除（額度釋放時間依發卡銀行而定）。' }
        </p>
        <Link className="btn primary block" to={ `/orders/${order.id}` }>查看訂單</Link>
      </div>
    );
  }

  if ( order.status !== 'pending_dispatch' || !order.needs_reschedule_at ) {
    return (
      <div className="page">
        <h2>這筆訂單目前不需要改時段</h2>
        <p className="muted">
          { order.status === 'cancelled' ? '這筆預約已取消。' : '可能已經改過時段，或已有師傅接單。' }
        </p>
        <Link className="btn block" to={ `/orders/${order.id}` }>查看訂單</Link>
      </div>
    );
  }

  const orig = taipeiParts( order.slot_start );

  async function reschedule() {
    if ( !slot ) {
      return;
    }
    setBusy( true );
    setError( undefined );
    const { error: e } = await supabase.rpc( 'customer_reschedule', {
      p_order_id: order!.id, p_slot_start: slot.start, p_slot_end: slot.end,
    });
    setBusy( false );
    if ( e ) {
      return setError( e.code === '23514' ? e.message : '改時段失敗：' + e.message );
    }
    void kickDispatch( order!.id );
    setDone( 'rescheduled' );
  }

  async function withdraw() {
    setBusy( true );
    setError( undefined );
    const { error: e } = await supabase.rpc( 'customer_withdraw', { p_order_id: order!.id });
    setBusy( false );
    if ( e ) {
      return setError( e.code === '23514' ? e.message : '取消失敗：' + e.message );
    }
    setDone( 'withdrawn' );
  }

  return (
    <div className="page with-footer">
      <h1>改時段或取消</h1>
      { order.no_master_until ? (
        <div className="geo-warn">
          這一區目前沒有師傅能接這類工作，改時段也還沒有空檔，平台正在協助安排；有師傅能接時會再用 LINE 通知您。
          <strong>{ shortTime( order.no_master_until )}</strong> 前仍無法安排，系統會自動取消並解除預授權，不收任何費用。
          您也可以現在取消。
        </div>
      ) : (
        <div className="geo-warn">
          您選的 <strong>{ slotText( order.slot_start, order.slot_end )}</strong> 目前沒有師傅排得進去。
          請改選其他時段，或取消預約（不收任何費用）。若在原時段開始前沒有回覆，系統會自動取消並解除預授權。
        </div>
      )}

      <SlotPicker
        district={ order.district }
        category={ order.category }
        lat={ order.lat }
        lng={ order.lng }
        value={ slot }
        onChange={( s ) => {
          setSlot( s );
          setError( undefined );
        }}
        lastDate={ lastDate }
        exclude={{ date: orig.date, code: SLOT_CODE[ orig.time.slice( 0, 2 )] ?? '' }}
        orderId={ order.id }
      />
      { lastDate && (
        <p className="muted small">預授權有效期限內才能改（{ Number( lastDate.slice( 5, 7 ))}/{ Number( lastDate.slice( 8 ))} 以前），沿用原本的預授權。</p>
      )}

      { error && <p className="field-error">{ error }</p> }

      <section className="field">
        { confirmWithdraw ? (
          <div className="card">
            <p style={{ marginTop: 0 }}>確定要取消這筆預約嗎？不收任何費用，預授權會立即解除。</p>
            <div className="pick-row">
              <button type="button" className="btn" onClick={() => setConfirmWithdraw( false )} disabled={ busy }>不要</button>
              <button type="button" className="btn danger" onClick={ withdraw } disabled={ busy }>確定取消</button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn block danger-outline" onClick={() => setConfirmWithdraw( true )}>
            不改了，取消預約（不收費）
          </button>
        )}
      </section>

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={ reschedule } disabled={ busy || !slot }>
          { busy ? '處理中…' : slot ? `改到 ${slotText( slot.start, slot.end )}` : '請選擇新時段' }
        </button>
      </footer>
    </div>
  );
}
