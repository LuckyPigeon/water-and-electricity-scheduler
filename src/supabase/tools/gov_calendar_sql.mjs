/* global fetch, process, console */
// 政府辦公日曆 → SQL（貼到 Supabase SQL Editor 執行）
// 資料：政府資料開放平臺「中華民國政府行政機關辦公日曆表」的 JSON 原始資料，
//   取自 github.com/880831ian/taiwan-calendar 的 data/{年}.json（欄位與官方 CSV 相同：西元日期、星期、是否放假、備註）
// 用法（在 repo 根目錄）：
//   node src/supabase/tools/gov_calendar_sql.mjs 2026 2027 > gov_calendar.sql      # 從 GitHub 下載
//   node src/supabase/tools/gov_calendar_sql.mjs ./2028.json > gov_calendar.sql     # 用下載好的檔案（JSON 或官方 CSV）
// 產生的 SQL：寫進暫存表 gov_calendar_raw → 呼叫 gov_calendar_import() 轉進 gov_calendar（014）
import { readFile } from 'node:fs/promises';

const SOURCE = ( year ) => `https://raw.githubusercontent.com/880831ian/taiwan-calendar/master/data/${year}.json`;

async function load( arg ) {
  const text = /^\d{4}$/.test( arg )
    ? await fetch( SOURCE( arg )).then(( r ) => {
      if ( !r.ok ) {
        throw new Error( `${arg} 年下載失敗（HTTP ${r.status}），可能還沒公布` );
      }
      return r.text();
    })
    : await readFile( arg, 'utf8' );
  const clean = text.replace( /^\uFEFF/, '' ).trim();
  if ( clean.startsWith( '[' )) {
    return JSON.parse( clean );
  }
  // 官方 CSV：西元日期,星期,是否放假,備註
  return clean.split( /\r?\n/ ).slice( 1 ).filter( Boolean ).map(( line ) => {
    const [ d, w, h, ...note ] = line.split( ',' );
    return { 西元日期: d, 星期: w, 是否放假: h, 備註: note.join( ',' ) };
  });
}

const q = ( s ) => `'${String( s ?? '' ).trim().replaceAll( '\'', '\'\'' )}'`;
const args = process.argv.slice( 2 );
if ( args.length === 0 ) {
  console.error( '用法：node gov_calendar_sql.mjs 2026 2027（或檔案路徑）' );
  process.exit( 1 );
}
const rows = ( await Promise.all( args.map( load ))).flat();
console.log( `-- 政府辦公日曆：${args.join( '、' )}，共 ${rows.length} 天（gov_calendar_sql.mjs 產生）` );
console.log( 'delete from public.gov_calendar_raw;' );
console.log( 'insert into public.gov_calendar_raw ("西元日期", "星期", "是否放假", "備註") values' );
console.log( rows.map(( r ) => `  (${q( r.西元日期 )}, ${q( r.星期 )}, ${q( r.是否放假 )}, ${q( r.備註 )})` ).join( ',\n' ) + ';' );
console.log( 'select * from public.gov_calendar_import();' );
