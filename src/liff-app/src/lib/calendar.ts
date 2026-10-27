// 假日判斷（C-04）：週六、週日算假日
// TODO（待定案）：改讀政府辦公日曆（國定假日、補班日），補班日的週六算平日，並帶出假日名稱
const WEEKDAYS = [ '日', '一', '二', '三', '四', '五', '六' ];

export interface DayInfo {
  holiday: boolean;
  name?: string; // 假日名稱（例：國慶日）；一般週末為 undefined
  weekday: string; // 六
}

export function dayInfo( date: string ): DayInfo {
  const [ y, m, d ] = date.split( '-' ).map( Number );
  const wd = new Date( Date.UTC( y, m - 1, d )).getUTCDay();
  return { holiday: wd === 0 || wd === 6, weekday: WEEKDAYS[ wd ]};
}
