// 日期＋時段選擇（下單步驟 3 與案主改時段頁共用）
// - 日期：明天起、7 天內；每晚 19:00 後不開放隔天；lastDate 可再限制（改時段只能在原預授權期限內）
// - 時段：依資料庫估算顯示「已排滿」，並推薦同一天其他時段或之後最近有空的時段（C-04）
import { useEffect, useMemo, useState } from 'react';
import { bookableDates, hhmm, taipeiIso, type BookableDate } from '../lib/booking';
import { slotAvailability } from '../lib/dispatch';
import { useTimeSlots, type TimeSlot } from '../lib/refData';

export interface PickedSlot {
  date: string;
  code: string;
  name: string;
  start: string;
  end: string;
}

interface Props {
  district: string;
  category: string;
  lat: number;
  lng: number;
  value?: { date: string; code: string };
  onChange: ( slot: PickedSlot | undefined ) => void;
  lastDate?: string; // YYYY-MM-DD（含）
  exclude?: { date: string; code: string }; // 原本的時段（改時段時不能再選）
}

function toPicked( date: string, s: TimeSlot ): PickedSlot {
  return {
    date,
    code: s.code,
    name: s.name,
    start: taipeiIso( date, s.start_time ),
    end: taipeiIso( date, s.end_time ),
  };
}

export default function SlotPicker({ district, category, lat, lng, value, onChange, lastDate, exclude }: Props ) {
  const slots = useTimeSlots();
  const { dates, tomorrowClosed } = useMemo(() => {
    const r = bookableDates();
    return { ...r, dates: lastDate ? r.dates.filter(( d ) => d.date <= lastDate ) : r.dates };
  }, [ lastDate ]);
  const [ date, setDate ] = useState<string | undefined>(
    value && dates.some(( d ) => d.date === value.date ) ? value.date : undefined,
  );
  // 每天的可用狀態：undefined = 還沒查；{} 查詢失敗時當作都可選（送出時資料庫仍會把關）
  const [ avail, setAvail ] = useState<Record<string, Record<string, boolean>>>({});
  const [ suggestion, setSuggestion ] = useState<{ d: BookableDate; s: TimeSlot } | null>();

  const key = `${district}|${category}|${lat}|${lng}`;
  useEffect(() => setAvail({}), [ key ]);

  useEffect(() => {
    if ( !date || avail[ date ]) {
      return;
    }
    slotAvailability({ district, category, lat, lng, date })
      .then(( r ) => setAvail(( a ) => ({ ...a, [ date ]: r })))
      .catch(() => setAvail(( a ) => ({ ...a, [ date ]: {}})));
  }, [ date, avail, district, category, lat, lng ]);

  const isFull = ( d: string, code: string ) =>
    ( exclude?.date === d && exclude.code === code ) || avail[ d ]?.[ code ] === false;
  const dayAvail = date ? avail[ date ] : undefined;
  const allFull = Boolean( date && dayAvail && slots.data?.every(( s ) => isFull( date, s.code )));

  // 這天都滿了：往後找最近一個有空的時段推薦
  useEffect(() => {
    if ( !allFull || !date || !slots.data ) {
      setSuggestion( undefined );
      return;
    }
    let cancelled = false;
    ( async () => {
      for ( const d of dates.filter(( x ) => x.date > date )) {
        const r = avail[ d.date ]
          ?? ( await slotAvailability({ district, category, lat, lng, date: d.date }).catch(() => ({})));
        if ( cancelled ) {
          return;
        }
        setAvail(( a ) => ( a[ d.date ] ? a : { ...a, [ d.date ]: r }));
        const isExcluded = ( code: string ) => exclude?.date === d.date && exclude.code === code;
        const s = slots.data!.find(( x ) => r[ x.code ] !== false && !isExcluded( x.code ));
        if ( s ) {
          return setSuggestion({ d, s });
        }
      }
      if ( !cancelled ) {
        setSuggestion( null );
      }
    })();
    return () => {
      cancelled = true;
    };
    // avail 不放進依賴：只在「這天都滿」時找一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ allFull, date, slots.data, dates ]);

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
        <div className="date-row">
          { dates.map(( d ) => (
            <button key={ d.date } type="button" className={ d.date === date ? 'date-chip selected' : 'date-chip' }
              aria-pressed={ d.date === date }
              onClick={() => {
                setDate( d.date );
                onChange( undefined );
              }}>
              <span className="small">{ d.relative ?? `週${d.weekday}` }</span>
              <strong>{ d.md }</strong>
              { d.relative && <span className="small muted">週{ d.weekday }</span> }
            </button>
          ))}
        </div>
        { tomorrowClosed && <p className="muted small">已過 19:00，明天的時段不開放預約，最早可選後天。</p> }
        { dates.length === 0 && <p className="geo-warn">已經沒有可以選的日期了。</p> }
      </section>

      <section className="field">
        <label>時段</label>
        { !date && <p className="muted small">請先選擇日期</p> }
        { date && !dayAvail && <p className="muted small">查詢師傅空檔中…</p> }
        <div className="slot-list">
          { slots.data.map(( s ) => {
            const full = Boolean( date && isFull( date, s.code ));
            const isSel = value?.date === date && value?.code === s.code;
            return (
              <button key={ s.code } type="button"
                className={ `slot-card${isSel ? ' selected' : ''}${full ? ' full' : ''}` }
                disabled={ !date || !dayAvail || full } aria-pressed={ isSel }
                onClick={() => onChange( toPicked( date!, s ))}>
                <strong>{ s.name }</strong>
                <span>{ hhmm( s.start_time )}–{ hhmm( s.end_time )}</span>
                { full && <span className="badge">{ exclude && exclude.date === date && exclude.code === s.code ? '原時段' : '已排滿' }</span> }
              </button>
            );
          })}
        </div>
        { date && dayAvail && !allFull && otherFree.length < slots.data.length && (
          <p className="muted small">已排滿的時段可以改選：{ otherFree.map(( s ) => s.name ).join( '、' )}，或其他日期。</p>
        )}
        { allFull && (
          <div className="geo-warn">
            這天的時段都已排滿。
            { suggestion === undefined && ' 正在找最近有空的時段…' }
            { suggestion === null && ' 可預約的日期內都沒有空檔，請稍後再試。' }
            { suggestion && (
              <button type="button" className="link-btn" onClick={() => {
                setDate( suggestion.d.date );
                onChange( toPicked( suggestion.d.date, suggestion.s ));
              }}>
                改選 { suggestion.d.md }（週{ suggestion.d.weekday }）{ suggestion.s.name } ›
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}
