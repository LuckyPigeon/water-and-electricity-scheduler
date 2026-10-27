// 假日判斷（C-04）：政府行政機關辦公日曆（gov_calendar，每年匯入一次）
// - 國定假日、週末算假日；補班日的週六算平日；日期旁顯示假日名稱（例：國慶日）
// - 日曆裡沒有那天（還沒匯入）：退回「週六、週日算假日」
import { useEffect, useState } from 'react';
import { supabase } from './supabase';

const WEEKDAYS = [ '日', '一', '二', '三', '四', '五', '六' ];

export interface CalendarRow {
  day: string; // YYYY-MM-DD
  is_holiday: boolean;
  name: string | null;
}
export type Calendar = Record<string, CalendarRow>;

export interface DayInfo {
  holiday: boolean;
  name?: string; // 假日名稱（例：國慶日）、補班日為「補班」；一般週末為 undefined
  weekday: string; // 六
  fromCalendar: boolean; // false：日曆沒有這天，用週末判斷
}

export function dayInfo( date: string, cal?: Calendar ): DayInfo {
  const [ y, m, d ] = date.split( '-' ).map( Number );
  const wd = new Date( Date.UTC( y, m - 1, d )).getUTCDay();
  const row = cal?.[ date ];
  if ( row ) {
    return { holiday: row.is_holiday, name: row.name ?? undefined, weekday: WEEKDAYS[ wd ], fromCalendar: true };
  }
  return { holiday: wd === 0 || wd === 6, weekday: WEEKDAYS[ wd ], fromCalendar: false };
}

export async function loadCalendar( from: string, to: string ): Promise<Calendar> {
  const { data, error } = await supabase.from( 'gov_calendar' ).select( 'day, is_holiday, name' )
    .gte( 'day', from ).lte( 'day', to );
  if ( error ) {
    throw new Error( error.message );
  }
  return Object.fromEntries(( data as CalendarRow[]).map(( r ) => [ r.day, r ]));
}

// 讀某段日期的日曆；讀不到（網路、還沒跑 014）就當作空的，退回週末判斷
export function useCalendar( from?: string, to?: string ): Calendar | undefined {
  const key = `${from}|${to}`;
  const [ state, setState ] = useState<{ key: string; cal: Calendar }>();
  useEffect(() => {
    if ( !from || !to ) {
      return;
    }
    let cancelled = false;
    loadCalendar( from, to ).catch(() => ({}) as Calendar ).then(( cal ) => {
      if ( !cancelled ) {
        setState({ key: `${from}|${to}`, cal });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ from, to ]);
  return state?.key === key ? state.cal : undefined;
}
