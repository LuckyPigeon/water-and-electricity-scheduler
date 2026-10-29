// 下單步驟 4：確認預約與預授權（C-05）
// 送出 = 建立訂單（orders）→ 預授權 $300（MVP 為假金流 mock_authorize）→ 派單（Edge Function dispatch）→ 完成頁
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import StepHeader from '../../components/StepHeader';
import { formatSlot } from '../../lib/booking';
import { kickDispatch } from '../../lib/dispatch';
import { hasBigJobHint, hasContact, recordHints, type HintRecord } from '../../lib/hints';
import { answersFor, intakeLines } from '../../lib/intake';
import { PreauthFaq, PreauthSummary } from '../../components/PreauthInfo';
import { authorize, PLATFORM_FEE, PREAUTH_AMOUNT } from '../../lib/payment';
import { useCategories } from '../../lib/refData';
import { supabase } from '../../lib/supabase';
import { useDraft } from '../../order/draft';

export default function StepConfirm() {
  const navigate = useNavigate();
  const { draft, update, reset } = useDraft();
  const categories = useCategories();
  const [ agreed, setAgreed ] = useState( false );
  const [ submitting, setSubmitting ] = useState( false );
  const [ error, setError ] = useState<string>();
  const [ doneId, setDoneId ] = useState<string>();

  // 送出成功：草稿已清空，直接去完成頁（要放在下面的檢查之前，否則會被導回步驟 1）
  if ( doneId ) {
    return <Navigate to={ `/orders/${doneId}` } replace />;
  }

  if ( !draft.geo || !draft.district ) {
    return <Navigate to="/order/new" replace />;
  }
  if ( draft.media.length === 0 ) {
    return <Navigate to="/order/new/media" replace />;
  }
  if ( !draft.slot ) {
    return <Navigate to="/order/new/slot" replace />;
  }

  const { geo, slot, property } = draft;
  const categoryName = categories.data?.find(( c ) => c.code === draft.category )?.name ?? draft.category;
  const photos = draft.media.filter(( m ) => m.kind === 'image' ).length;
  const videos = draft.media.filter(( m ) => m.kind === 'video' ).length;
  const propertyText = [
    property.building,
    property.elevator === undefined ? undefined : property.elevator ? '有電梯' : '無電梯',
    property.floor !== undefined ? ( property.floor < 0 ? `地下 ${-property.floor} 樓` : `${property.floor} 樓` ) : undefined,
    property.age ? `屋齡 ${property.age}` : undefined,
  ]
    .filter( Boolean )
    .join( '・' );

  async function submit() {
    if ( !agreed ) {
      return;
    }
    setSubmitting( true );
    setError( undefined );
    try {
      // 1. 建立訂單（重試時沿用已建立的訂單，不重複建單）
      let orderId = draft.orderId;
      if ( !orderId ) {
        const { data, error: insErr } = await supabase
          .from( 'orders' )
          .insert({
            category: draft.category,
            description: draft.description?.trim() || null,
            district: draft.district,
            address: `台中市${draft.district}${draft.address.trim()}`,
            lat: geo!.lat,
            lng: geo!.lng,
            place_id: geo!.placeId || null,
            property_info: property,
            media_paths: draft.media.map(( m ) => m.path ),
            slot_start: slot!.start,
            slot_end: slot!.end,
            slot_note: draft.slotNote?.trim() || null,
            intake_answers: answersFor( draft.category, draft.intake ),
          })
          .select( 'id' )
          .single();
        if ( insErr ) {
          // check_booking 觸發器的錯誤訊息是中文，可直接顯示（例：19:00 後不開放隔天時段）
          throw new Error( insErr.code === '23514' ? insErr.message : '建立訂單失敗：' + insErr.message );
        }
        orderId = data.id as string;
        update({ orderId });
        // 提示紀錄（不等結果、失敗不影響下單）
        const hints: HintRecord[] = [];
        if ( draft.keywordHintShown ) {
          hints.push({ kind: 'keyword', field: 'description', still_present: hasBigJobHint( draft.description )});
        }
        if ( draft.contactHintSlotNote ) {
          hints.push({ kind: 'contact', field: 'slot_note', still_present: hasContact( draft.slotNote )});
        }
        void recordHints( orderId, hints );
      }

      // 2. 預授權 $300（MVP 模擬）
      await authorize( orderId );

      // 3. 請系統派單（不等結果；失敗時每 5 分鐘的排程會補派）
      void kickDispatch( orderId );

      // 4. 完成：清掉草稿，到完成頁
      setDoneId( orderId );
      reset();
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    } finally {
      setSubmitting( false );
    }
  }

  return (
    <div className="page with-footer">
      <StepHeader step={ 3 } />

      <section className="summary">
        <Row label="修繕項目" value={ categoryName } />
        { intakeLines( answersFor( draft.category, draft.intake )).map(( t ) => <Row key={ t } label="" value={ t } /> )}
        { draft.description && <Row label="問題描述" value={ draft.description } /> }
        <Row label="地址" value={ geo.formatted } />
        <Row label="房屋" value={ propertyText } />
        <Row label="照片／影片" value={[ photos && `照片 ${photos} 張`, videos && `影片 ${videos} 支` ].filter( Boolean ).join( '、' )} />
        <Row label="預約時段" value={ formatSlot( slot )} strong />
        { draft.slotNote && <Row label="時段備註" value={ `${draft.slotNote}（僅供師傅參考）` } /> }
        { /* 訂單已建立（只差預授權）時不能再改內容，避免改了卻沒寫進訂單 */ }
        { !draft.orderId && (
          <button type="button" className="link-btn" onClick={() => navigate( '/order/new' )}>
            修改內容
          </button>
        )}
      </section>

      <section className="field">
        <label>付款與規則</label>
        <PreauthSummary />

        <ul className="rules">
          <li>
            <strong>抵達時間：</strong>所選時段是理想時段，保證師傅在時段內抵達；確切時間會在前一晚 21:00
            排程後通知，請依整個時段安排請假或空閒時間。
          </li>
          <li>
            <strong>取消：</strong>預約日<strong>前一晚 21:00</strong> 前取消免費；<strong>21:00 後</strong>（含當天）
            <strong>取消收取 ${ PREAUTH_AMOUNT }</strong>。
          </li>
          <li>
            <strong>聯絡不到：</strong>師傅到場後聯絡不到您，視同取消並<strong>收取 ${ PREAUTH_AMOUNT } 出車費</strong>
            （不論原因，因為師傅已經出車）。
          </li>
          <li>
            <strong>到場估價不施工：</strong>師傅到場報價後您決定不施工，<strong>不收 ${ PREAUTH_AMOUNT }</strong>；{ '' }
            出車費由師傅現場向您收取（金額由師傅決定），{ '' }
            <strong>另收媒合完成費 ${ PLATFORM_FEE }</strong>{ PLATFORM_FEE === 0 && '（測試期間免收）' }。
          </li>
          <li>
            <strong>師傅無法前往：</strong>我們會通知您選擇撤單或改期，不收任何費用；若在預約時段開始前未回覆，視同撤單，預授權立即解除。
          </li>
          <li>
            <strong>現場加做：</strong>師傅後面可能還有其他預約，現場臨時加做的項目，師傅可能需要請您另外預約；{ '' }
            想一起處理的問題請寫在問題描述裡。
          </li>
          <li>
            <strong>費用：</strong>施工費由師傅現場報價、直接向您收取，平台不經手；媒合完成費 ${ PLATFORM_FEE }
            { PLATFORM_FEE === 0 && '（測試期間免收）' }。
          </li>
          <li>
            <strong>晚上與假日：</strong>部分師傅晚上或假日會加收費用，實際以師傅報價為準。
          </li>
          <li>
            <strong>照片／影片：</strong>只用於這筆服務（師傅評估、雙方證明、處理糾紛），平台不公開、不用於行銷或 AI
            訓練、不提供第三方。
          </li>
          <li>
            <strong>平台角色：</strong>本平台只負責媒合，不雇用、不指派師傅；與師傅在平台外的聯絡內容，平台無法負責。
          </li>
        </ul>

        <label className="agree">
          <input type="checkbox" checked={ agreed } onChange={( e ) => setAgreed( e.target.checked )} />
          <span>我已閱讀並同意以上規則</span>
        </label>
      </section>

      { error && <p className="field-error">{ error }</p> }

      <PreauthFaq />

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={ submit } disabled={ !agreed || submitting }>
          { submitting ? '送出中…' : agreed ? `同意規則，送出預約（暫時保留 $${PREAUTH_AMOUNT}）` : '請先勾選同意規則' }
        </button>
      </footer>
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
