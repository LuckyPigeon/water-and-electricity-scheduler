// 下單步驟 3：預約時段（C-04）
// - 日期：明天起、7 天內（預授權有效天數）；每晚 19:00 後不開放隔天（留時間派單）
// - 時段：time_slots 設定表（上午／下午／晚上），保證師傅在時段內抵達，確切時間前一晚通知
// - 「已排滿」要等 W3 派單試排完成才判斷得出來，目前所有時段都可選（fullSlots 先留空）
import { useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import StepHeader from '../../components/StepHeader';
import { bookableDates, hhmm, taipeiIso } from '../../lib/booking';
import { useTimeSlots } from '../../lib/refData';
import { supabase } from '../../lib/supabase';
import { useDraft } from '../../order/draft';

export default function StepSlot() {
  const navigate = useNavigate();
  const { draft, update } = useDraft();
  const slots = useTimeSlots();
  const { dates, tomorrowClosed } = useMemo(() => bookableDates(), []);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();

  // 草稿裡的日期已經過了可預約範圍（例如隔天才回來繼續填）→ 當作沒選
  const saved = draft.slot && dates.some((d) => d.date === draft.slot!.date) ? draft.slot : undefined;
  const [date, setDate] = useState<string | undefined>(saved?.date);
  const [code, setCode] = useState<string | undefined>(saved?.code);

  // W3：依派單試排結果填入「該日已排滿的時段代碼」
  const fullSlots = new Set<string>();

  // 前面步驟沒完成就回去
  if (!draft.geo || !draft.district) return <Navigate to="/order/new" replace />;
  if (draft.media.length === 0) return <Navigate to="/order/new/media" replace />;

  if (slots.error) return <div className="page"><p className="err">{slots.error}</p></div>;
  if (!slots.data) return <div className="center muted">載入中…</div>;

  const selected = slots.data.find((s) => s.code === code);

  async function next() {
    if (!date || !selected) {
      setError('請選擇日期與時段');
      return;
    }
    const slot = {
      date,
      code: selected.code,
      name: selected.name,
      start: taipeiIso(date, selected.start_time),
      end: taipeiIso(date, selected.end_time),
    };
    setChecking(true);
    setError(undefined);
    // 資料庫最後把關：服務區域、時段、19:00 截止、7 天內
    const { data, error: rpcError } = await supabase.rpc('check_booking', {
      p_district: draft.district,
      p_slot_start: slot.start,
      p_slot_end: slot.end,
    });
    setChecking(false);
    if (rpcError) {
      setError('時段檢查失敗，請稍後再試');
      return;
    }
    if (data) {
      setError(data as string); // 例：每晚 19:00 後不開放隔天時段，請改選後天以後
      return;
    }
    update({ slot });
    navigate('/order/new/confirm');
  }

  return (
    <div className="page with-footer">
      <StepHeader step={2} />

      <div className="info-box">
        <strong>保證師傅在您選的時段內抵達。</strong>
        <br />
        系統會把師傅隔天的訂單排成順路路線，確切抵達時間會在<strong>前一晚 21:00 後</strong>通知您，請依整個時段安排在家。
      </div>

      <section className="field">
        <label>日期</label>
        <div className="date-row">
          {dates.map((d) => (
            <button
              key={d.date}
              type="button"
              className={d.date === date ? 'date-chip selected' : 'date-chip'}
              aria-pressed={d.date === date}
              onClick={() => {
                setDate(d.date);
                setError(undefined);
              }}
            >
              <span className="small">{d.relative ?? `週${d.weekday}`}</span>
              <strong>{d.md}</strong>
              {d.relative && <span className="small muted">週{d.weekday}</span>}
            </button>
          ))}
        </div>
        {tomorrowClosed && <p className="muted small">已過 19:00，明天的時段不開放預約，最早可選後天。</p>}
      </section>

      <section className="field">
        <label>時段</label>
        {!date && <p className="muted small">請先選擇日期</p>}
        <div className="slot-list">
          {slots.data.map((s) => {
            const full = fullSlots.has(s.code);
            const isSel = s.code === code;
            return (
              <button
                key={s.code}
                type="button"
                className={`slot-card${isSel ? ' selected' : ''}${full ? ' full' : ''}`}
                disabled={!date || full}
                aria-pressed={isSel}
                onClick={() => {
                  setCode(s.code);
                  setError(undefined);
                }}
              >
                <strong>{s.name}</strong>
                <span>
                  {hhmm(s.start_time)}–{hhmm(s.end_time)}
                </span>
                {full && <span className="badge">已排滿</span>}
              </button>
            );
          })}
        </div>
        {date && slots.data.every((s) => fullSlots.has(s.code)) && (
          <p className="geo-warn">這天的時段都已排滿，請改選其他日期。</p>
        )}
      </section>

      {error && <p className="field-error">{error}</p>}

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={next} disabled={checking || !date || !code}>
          {checking ? '確認時段中…' : '下一步：確認預約'}
        </button>
      </footer>
    </div>
  );
}
