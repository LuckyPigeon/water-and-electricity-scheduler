// 日期＋時段選擇（下單步驟 3 與案主改時段頁共用）
// - 日期：明天起、7 天內；每晚 19:00 後不開放隔天；lastDate 可再限制（改時段只能在原預授權期限內）
// - 打開時一次查好每一天的空檔（資料庫估算）：整天都滿的日期標「已排滿」不能點；全部都滿時直接提示（C-04）
// - 改時段時帶 orderId：拒絕或逾時過這張單的師傅不算空檔（C-17）
// - 選了日期後，滿的時段標「已排滿」，並提示這天還有哪些時段可選
import { useEffect, useMemo, useState } from 'react';
import { addDays, bookableDates, hhmm, taipeiIso, type BookableDate } from '../lib/booking';
import { dayInfo, useCalendar } from '../lib/calendar';
import { slotAvailability } from '../lib/dispatch';
import { taipeiParts } from '../lib/format';
import { useTimeSlots, type TimeSlot } from '../lib/refData';

export interface PickedSlot {
  date: string;
  code: string;
  name: string;
  start: string;
  end: string;
}

export interface ServerSlots {
  first_date: string;
  last_date: string;
  options: { date: string; code: string; slot_start: string; slot_end: string }[];
}

type Props = {
  value?: { date: string; code: string };
  onChange: ( slot: PickedSlot | undefined ) => void;
  lastDate?: string; // YYYY-MM-DD（含）
  exclude?: { date: string; code: string }; // 原本的時段（改時段時不能再選）
  orderId?: string; // 改時段時：這張單
} & (
  | { serverSlots?: undefined; district: string; category: string; lat: number; lng: number }
  | { serverSlots: ServerSlots; district?: never; category?: never; lat?: never; lng?: never }
);

function toPicked( date: string, s: TimeSlot ): PickedSlot {
  return {
    date,
    code: s.code,
    name: s.name,
    start: taipeiIso( date, s.start_time ),
    end: taipeiIso( date, s.end_time ),
  };
}

export default function SlotPicker({
  district, category, lat, lng, value, onChange, lastDate, exclude, orderId, serverSlots,
}: Props ) {
  const slots = useTimeSlots();
  const { dates, tomorrowClosed } = useMemo(() => {
    if ( serverSlots ) {
      const dates: BookableDate[] = [];
      for ( let date = serverSlots.first_date; date <= serverSlots.last_date; date = addDays( date, 1 )) {
        const { m, d, wd } = taipeiParts( `${date}T12:00:00+08:00` );
        dates.push({ date, md: `${m}/${d}`, weekday: wd });
      }
      return { dates, tomorrowClosed: false };
    }
    const r = bookableDates();
    return { ...r, dates: lastDate ? r.dates.filter(( d ) => d.date <= lastDate ) : r.dates };
  }, [ lastDate, serverSlots ]);
  // 每天每個時段是否還有師傅有容量；查詢失敗的那天當作都可選（送出時資料庫仍會把關）
  // 結果記住是哪一組條件查的，條件（地址、分類、日期範圍）改了就重查
  const queryKey = `${district}|${category}|${lat}|${lng}|${orderId ?? ''}|${dates.map(( d ) => d.date ).join( ',' )}`;
  const [ loaded, setLoaded ] = useState<{ key: string; avail: Record<string, Record<string, boolean>> }>();
  const avail = loaded?.key === queryKey ? loaded.avail : undefined;
  const [ picked, setPicked ] = useState<string | undefined>( value?.date );
  // 政府辦公日曆：日期旁標出假日名稱（國慶日）與補班日
  const calendar = useCalendar( dates[ 0 ]?.date, dates[ dates.length - 1 ]?.date );

  // 打開時一次查好所有可預約日期（資料庫估算，不呼叫 ORS）
  useEffect(() => {
    if ( serverSlots ) {
      return;
    }
    let cancelled = false;
    Promise.all( dates.map(( d ) =>
      slotAvailability({ district, category, lat, lng, date: d.date, orderId })
        .catch(() => ({}) as Record<string, boolean> )
        .then(( r ) => [ d.date, r ] as const ),
    )).then(( rows ) => {
      if ( !cancelled ) {
        setLoaded({ key: queryKey, avail: Object.fromEntries( rows )});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ queryKey, dates, district, category, lat, lng, orderId, serverSlots ]);

  const ready = Boolean( serverSlots || avail );
  const serverSlot = ( date: string, code: string ) =>
    serverSlots?.options.find(( s ) => s.date === date && s.code === code );
  const isExcluded = ( d: string, code: string ) => exclude?.date === d && exclude.code === code;
  const isFull = ( d: string, code: string ) => isExcluded( d, code ) ||
    ( serverSlots ? !serverSlot( d, code ) : avail?.[ d ]?.[ code ] === false );
  const dayFull = ( d: string ) => Boolean( ready && slots.data?.every(( s ) => isFull( d, s.code )));
  const allDaysFull = Boolean( ready && dates.length > 0 && dates.every(( d ) => dayFull( d.date )));
  // 原本選的日期（例如草稿）後來滿了，就當作沒選
  const date = picked && dates.some(( d ) => d.date === picked ) && !dayFull( picked ) ? picked : undefined;
  // 帶進來的已選時段（草稿）查完發現已排滿 → 清掉，避免用滿的時段送出
  const valueFull = Boolean( value && ready && isFull( value.date, value.code ));
  useEffect(() => {
    if ( valueFull ) {
      onChange( undefined );
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ valueFull ]);

  if ( slots.error ) {
    return <p className="err">{ slots.error }</p>;
  }
  if ( !slots.data ) {
    return <p className="muted">載入中…</p>;
  }

  const otherFree = date ? slots.data.filter(( s ) => !isFull( date, s.code )) : [];

  return (
    <>
      <section className="field">
        <label>日期</label>
        { !ready && <p className="muted small">查詢師傅空檔中…</p> }
        { allDaysFull && (
          <p className="geo-warn">{ dates.length } 天內都沒有師傅有空檔，請稍後再試，或聯絡我們。</p>
        )}
        <div className="date-row">
          { dates.map(( d ) => {
            const full = dayFull( d.date );
            const info = dayInfo( d.date, calendar );
            return (
              <button key={ d.date } type="button"
                className={ `date-chip${d.date === date ? ' selected' : ''}${full ? ' full' : ''}` }
                aria-pressed={ d.date === date }
                disabled={ !ready || full }
                onClick={() => {
                  setPicked( d.date );
                  onChange( undefined );
                }}>
                <span className="small">{ d.relative ?? `週${d.weekday}` }</span>
                <strong>{ d.md }</strong>
                { full
                  ? <span className="small full-text">已排滿</span>
                  : d.relative && <span className="small muted">週{ d.weekday }</span> }
                { info.name && <span className={ info.holiday ? 'small holiday-text' : 'small muted' }>{ info.name }</span> }
              </button>
            );
          })}
        </div>
        { tomorrowClosed && <p className="muted small">已過 19:00，明天的時段不開放預約，最早可選後天。</p> }
        { dates.length === 0 && <p className="geo-warn">已經沒有可以選的日期了。</p> }
      </section>

      { !allDaysFull && (
        <section className="field">
          <label>時段</label>
          { !date && ready && <p className="muted small">請先選擇日期</p> }
          <div className="slot-list">
            { slots.data.map(( s ) => {
              const full = Boolean( date && isFull( date, s.code ));
              const isSel = value?.date === date && value?.code === s.code;
              const option = date ? serverSlot( date, s.code ) : undefined;
              return (
                <button key={ s.code } type="button"
                  className={ `slot-card${isSel ? ' selected' : ''}${full ? ' full' : ''}` }
                  disabled={ !date || full } aria-pressed={ isSel }
                  onClick={() => onChange( option
                    ? { date: option.date, code: s.code, name: s.name, start: option.slot_start, end: option.slot_end }
                    : toPicked( date!, s ))}>
                  <strong>{ s.name }</strong>
                  <span>{ option ? taipeiParts( option.slot_start ).time : hhmm( s.start_time )}–
                    { option ? taipeiParts( option.slot_end ).time : hhmm( s.end_time )}</span>
                  { full && <span className="badge">{ date && isExcluded( date, s.code ) ? '原時段' : '已排滿' }</span> }
                </button>
              );
            })}
          </div>
          { date && otherFree.length < slots.data.length && (
            <p className="muted small">這天還可以選：{ otherFree.map(( s ) => s.name ).join( '、' )}。</p>
          )}
        </section>
      )}
    </>
  );
}
