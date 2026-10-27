// 下單步驟 3：預約時段（C-04）
// - 日期：明天起、7 天內（預授權有效天數）；每晚 19:00 後不開放隔天（留時間派單）
// - 時段：time_slots 設定表（上午／下午／晚上），保證師傅在時段內抵達，確切時間前一晚通知
// - 「已排滿」：資料庫估算（slot_availability，不呼叫 ORS），見 SlotPicker
// - 時段備註（選填，只供師傅參考）；晚上時段或假日的加價、施工時間提醒（第二層）
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import SlotPicker, { type PickedSlot } from '../../components/SlotPicker';
import StepHeader from '../../components/StepHeader';
import { bookableDates } from '../../lib/booking';
import { useCalendar } from '../../lib/calendar';
import { CONTACT_HINT, hasContact } from '../../lib/hints';
import { SLOT_NOTE_HINT, SLOT_NOTE_MAX, slotReminders } from '../../lib/notes';
import { supabase } from '../../lib/supabase';
import { useDraft } from '../../order/draft';

export default function StepSlot() {
  const navigate = useNavigate();
  const { draft, update } = useDraft();
  const [ checking, setChecking ] = useState( false );
  const [ error, setError ] = useState<string>();
  const [ slotNote, setSlotNote ] = useState( draft.slotNote ?? '' );
  // 草稿裡的日期已經過了可預約範圍（例如隔天才回來繼續填）→ 當作沒選
  const [ slot, setSlot ] = useState<PickedSlot | undefined>(() =>
    draft.slot && bookableDates().dates.some(( d ) => d.date === draft.slot!.date ) ? draft.slot : undefined,
  );

  const calendar = useCalendar( slot?.date, slot?.date );
  const contact = hasContact( slotNote );
  const [ contactShown, setContactShown ] = useState( false ); // 曾跳出聯絡方式提示

  // 前面步驟沒完成就回去
  if ( !draft.geo || !draft.district || !draft.category ) {
    return <Navigate to="/order/new" replace />;
  }
  if ( draft.media.length === 0 ) {
    return <Navigate to="/order/new/media" replace />;
  }

  async function next() {
    if ( !slot ) {
      setError( '請選擇日期與時段' );
      return;
    }
    setChecking( true );
    setError( undefined );
    // 資料庫最後把關：服務區域、時段、19:00 截止、7 天內
    const { data, error: rpcError } = await supabase.rpc( 'check_booking', {
      p_district: draft.district,
      p_slot_start: slot.start,
      p_slot_end: slot.end,
    });
    setChecking( false );
    if ( rpcError ) {
      setError( '時段檢查失敗，請稍後再試' );
      return;
    }
    if ( data ) {
      setError( data as string ); // 例：每晚 19:00 後不開放隔天時段，請改選後天以後
      return;
    }
    update(( d ) => ({
      slot,
      slotNote: slotNote.trim() || undefined,
      // 曾跳出聯絡方式提示：送出訂單時寫一筆提示紀錄（hint_events）
      contactHintSlotNote: d.contactHintSlotNote || contactShown,
    }));
    navigate( '/order/new/confirm' );
  }

  return (
    <div className="page with-footer">
      <StepHeader step={ 2 } />

      <div className="info-box">
        <strong>保證師傅在您選的時段內抵達。</strong>
        <br />
        系統會把師傅隔天的訂單排成順路路線，確切抵達時間會在<strong>前一晚 21:00 後</strong>通知您，請依整個時段安排在家。
      </div>

      <SlotPicker
        district={ draft.district }
        category={ draft.category }
        lat={ draft.geo.lat }
        lng={ draft.geo.lng }
        value={ slot }
        onChange={( s ) => {
          setSlot( s );
          setError( undefined );
        }}
      />

      { slot && slotReminders( slot.date, slot.code, draft.property.building, calendar ).map(( t ) => (
        <p key={ t } className="info-box">{ t }</p>
      ))}

      <section className="field">
        <label htmlFor="slot-note">時段備註 <span className="muted small">（選填）</span></label>
        <input id="slot-note" className="input" maxLength={ SLOT_NOTE_MAX } placeholder="例：19:00 後才有空"
          value={ slotNote } onChange={( e ) => {
            setSlotNote( e.target.value );
            if ( hasContact( e.target.value )) {
              setContactShown( true );
            }
          }} />
        <p className="muted small" style={{ margin: '4px 0 0' }}>{ SLOT_NOTE_HINT }</p>
        { contact && <p className="notice small">{ CONTACT_HINT }</p> }
      </section>

      { error && <p className="field-error">{ error }</p> }

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={ next } disabled={ checking || !slot }>
          { checking ? '確認時段中…' : '下一步：確認預約' }
        </button>
      </footer>
    </div>
  );
}
