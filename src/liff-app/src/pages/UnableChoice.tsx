import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import InfoTip from '../components/InfoTip';
import SlotPicker, { type PickedSlot, type ServerSlots } from '../components/SlotPicker';
import { invoke, kickDispatch } from '../lib/dispatch';
import { taipeiParts } from '../lib/format';
import { supabase } from '../lib/supabase';

type Mode = 'withdraw' | 'rematch';
type Choice = Mode | 'expired' | 'reauth_failed';

interface UnableEvent {
  id: number;
  deadline: string;
  choice: Choice | null;
}

interface Order {
  status: string;
  unable_pending_event_id: number | null;
  cancel_reason: string | null;
}

interface Result {
  outcome: Choice | 'pending';
  event_id: number;
  status: string;
}

interface Snapshot {
  order: Order;
  event: UnableEvent | null;
  slots?: ServerSlots;
}

const RESULT_TEXT: Record<Choice, string> = {
  withdraw: '已為您撤單，不收任何費用。預授權已解除，實際額度釋放時間依各家銀行規定。',
  rematch: '已重新為您媒合，找到師傅後會通知您。',
  expired: '已為您撤單，不收任何費用。預授權已解除，實際額度釋放時間依各家銀行規定。',
  reauth_failed: '已為您撤單，不收任何費用。預授權已解除，實際額度釋放時間依各家銀行規定。',
};

export default function UnableChoice({ mode }: { mode: Mode }) {
  const { id } = useParams();
  const { me } = useAuth();
  return <ChoicePage key={ `${id}:${me.id}:${mode}` } orderId={ id! } customerId={ me.id } mode={ mode } />;
}

function ChoicePage({ orderId, customerId, mode }: { orderId: string; customerId: string; mode: Mode }) {
  const [ snapshot, setSnapshot ] = useState<Snapshot | null>();
  const [ loadError, setLoadError ] = useState( false );
  const [ reload, setReload ] = useState( 0 );
  const [ expired, setExpired ] = useState( false );
  const [ slot, setSlot ] = useState<PickedSlot>();
  const [ busy, setBusy ] = useState( false );
  const submitting = useRef( false );
  const [ error, setError ] = useState<string>();
  const [ result, setResult ] = useState<Result>();
  const orderPath = `/orders/${orderId}`;
  const rematch = mode === 'rematch';

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<Snapshot | null> {
      const { data: order, error } = await supabase.from( 'orders' )
        .select( 'status, unable_pending_event_id, cancel_reason' )
        .eq( 'id', orderId ).eq( 'customer_id', customerId ).maybeSingle();
      if ( error && error.code !== '22P02' ) {
        throw error;
      }
      if ( !order ) {
        return null;
      }
      const { data: event, error: eventError } = await supabase.from( 'master_unable_events' )
        .select( 'id, deadline, choice' ).eq( 'order_id', orderId ).order( 'id', { ascending: false }).limit( 1 )
        .maybeSingle();
      if ( eventError ) {
        throw eventError;
      }
      const snapshot = { order, event: event as UnableEvent | null };
      if ( !rematch || !snapshot.event || snapshot.event.choice || order.unable_pending_event_id !== event?.id ||
        order.status === 'cancelled' || Date.now() >= Date.parse( snapshot.event.deadline )) {
        return snapshot;
      }
      const { data, error: slotsError } = await supabase.rpc( 'unable_rematch_options', { p_order_id: orderId });
      if ( slotsError ) {
        if ( Date.now() >= Date.parse( snapshot.event.deadline )) {
          return snapshot;
        }
        throw slotsError;
      }
      const options = data as Result & Partial<ServerSlots>;
      if ( options.event_id !== snapshot.event.id ) {
        throw new Error( '時段資料已更新' );
      }
      if ( options.outcome !== 'pending' ) {
        return {
          order: { ...order, status: options.status },
          event: { ...snapshot.event, id: options.event_id, choice: options.outcome },
        };
      }
      if ( !options.first_date || !options.last_date || !options.options ) {
        throw new Error( '時段資料已更新' );
      }
      return { ...snapshot, slots: { first_date: options.first_date, last_date: options.last_date,
        options: options.options }};
    }
    load().then(( data ) => {
      if ( !cancelled ) {
        setExpired( Boolean( data?.event && Date.now() >= Date.parse( data.event.deadline )));
        setSnapshot( data );
      }
    }, () => {
      if ( !cancelled ) {
        setLoadError( true );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ orderId, customerId, rematch, reload ]);

  const deadline = snapshot?.event?.deadline;
  useEffect(() => {
    if ( !deadline ) {
      return;
    }
    const timer = setTimeout(() => setExpired( true ), Math.max( 0, Date.parse( deadline ) - Date.now()));
    return () => clearTimeout( timer );
  }, [ deadline ]);

  function refresh() {
    setSnapshot( undefined );
    setLoadError( false );
    setExpired( false );
    setSlot( undefined );
    setReload(( n ) => n + 1 );
  }

  async function submit() {
    if ( submitting.current || !deadline || ( rematch && !slot )) {
      return;
    }
    if ( Date.now() >= Date.parse( deadline )) {
      setExpired( true );
      return;
    }
    submitting.current = true;
    setBusy( true );
    setError( undefined );
    try {
      // 舊頁面可能還開著，但同一張單已由新師傅建立另一筆事件。
      const { data: current, error: currentError } = await supabase.from( 'orders' )
        .select( 'unable_pending_event_id' ).eq( 'id', orderId ).eq( 'customer_id', customerId ).maybeSingle();
      if ( currentError ) {
        throw currentError;
      }
      if ( !current || current.unable_pending_event_id !== snapshot?.event?.id ) {
        refresh();
        return;
      }
      const { data, error } = rematch && slot
        ? await supabase.rpc( 'unable_rematch', {
          p_order_id: orderId, p_slot_start: slot.start, p_slot_end: slot.end,
        })
        : await supabase.rpc( 'unable_withdraw', { p_order_id: orderId });
      if ( error ) {
        setError( error.code === '23514' ? error.message : '送出失敗，請稍後再試。' );
        refresh();
        return;
      }
      const completed = data as Result;
      setResult( completed );
      if ( completed.outcome !== 'expired' && completed.outcome !== 'pending' ) {
        void invoke({ action: 'unable_choice', order_id: orderId, event_id: completed.event_id })
          .catch(( e ) => console.warn( 'unable_choice 通知失敗', e ));
      }
      if ( completed.outcome === 'rematch' && completed.status === 'pending_dispatch' ) {
        void kickDispatch( orderId );
      }
    } catch {
      setError( '送出失敗，請稍後再試。' );
      refresh();
    } finally {
      submitting.current = false;
      setBusy( false );
    }
  }

  if ( loadError ) {
    return <div className="page"><p className="err">載入失敗，請稍後再試</p>
      <button type="button" className="btn" onClick={ refresh }>重新載入</button></div>;
  }
  if ( snapshot === undefined ) {
    return <div className="center muted">載入中…</div>;
  }
  if ( !snapshot ) {
    return <div className="page"><h2>找不到這筆訂單</h2><Link to="/">回首頁</Link></div>;
  }

  const { order, event, slots } = snapshot;
  const status = result?.status ?? order.status;
  const choice = result?.outcome === 'pending' ? null : result?.outcome ?? event?.choice;
  const pending = Boolean( event && !choice && !result && !expired && event.id === order.unable_pending_event_id &&
    ( status === 'accepted' || status === 'scheduled' ));
  const p = deadline ? taipeiParts( deadline ) : undefined;

  return (
    <div className="page">
      <h1>師傅臨時無法前往</h1>
      { pending ? (
        <>
          { p && <p className="muted small">請於 <strong>{ p.m }/{ p.d }（{ p.wd }） { p.time }</strong> 前選擇，逾時自動撤單</p> }
          { !busy && <Link to={ `${orderPath}/unable/${rematch ? 'withdraw' : 'rematch'}` }>
            { rematch ? '撤單' : '繼續媒合' }
          </Link> }
          { rematch && slots && (
            <>
              <p>當天與隔天的路線已排定，可選擇後天起的時段。</p>
              <SlotPicker serverSlots={ slots } value={ slot } onChange={ setSlot } />
              <p>送出後，會重新預授權 <strong>$300</strong>（暫時保留額度，不是扣款；正常完工會取消）。
                <InfoTip label="預授權說明">送出時會先取消前一次預授權，再重新保留；前一次的額度釋放時間依各家銀行規定。</InfoTip>
              </p>
              <button type="button" className="btn primary block" onClick={ submit } disabled={ busy || !slot }>
                { busy ? '處理中…' : '繼續媒合' }
              </button>
            </>
          )}
          { !rematch && (
            <>
              <p>確定撤單嗎？不收任何費用，<strong>$300</strong> 預授權會立即解除。</p>
              <div className="pick-row">
                <button type="button" className="btn danger" onClick={ submit } disabled={ busy }>
                  { busy ? '處理中…' : '確定撤單' }
                </button>
                { !busy && <Link className="btn" to={ orderPath }>返回</Link> }
              </div>
            </>
          )}
          { error && <p className="field-error" role="alert">{ error }</p> }
        </>
      ) : (
        <>
          <p>{ status === 'cancelled' && ( !choice || choice === 'rematch' )
            ? `這筆預約已取消${order.cancel_reason ? `：${order.cancel_reason}` : '。'}`
            : choice ? RESULT_TEXT[ choice ]
              : expired && event && event.id === order.unable_pending_event_id
                ? '已超過回覆期限，將自動撤單'
                : '這筆訂單目前不在等待選擇' }</p>
          <Link className="btn primary block" to={ orderPath }>查看訂單</Link>
        </>
      )}
    </div>
  );
}
