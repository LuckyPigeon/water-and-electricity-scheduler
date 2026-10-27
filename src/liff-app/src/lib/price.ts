// 行情價顯示（C-01，10/27）：選分類後顯示參考工資區間；數字在 category_defaults（014），改數字不用改程式
// 「參考工資約 $500～1,200，材料另計，實際以師傅現場報價為準（參考行情，2026/10 整理）」
import type { Category, PriceRange } from './refData';

const money = ( n: number ) => `$${n.toLocaleString( 'en-US' )}`;
const range = ( r: PriceRange ) => ( r.min === r.max ? `約 ${money( r.min )}` : `約 ${money( r.min )}～${r.max.toLocaleString( 'en-US' )}` );

// answers：這個分類的下單引導答案；有對應的行就只顯示那幾行（例：馬桶選了「堵塞」只顯示堵塞那行）
export function priceLines( c: Category | undefined, answers: Record<string, string> = {}): string[] | undefined {
  const ranges = c?.price_ranges ?? [];
  if ( !c || ranges.length === 0 ) {
    return undefined;
  }
  const picked = Object.values( answers );
  const matched = ranges.filter(( r ) => r.answers?.some(( a ) => picked.includes( a )));
  const shown = matched.length > 0 ? matched : ranges;
  const body = shown.length === 1 && !shown[ 0 ].label
    ? `參考工資${range( shown[ 0 ])}`
    : `參考工資：${shown.map(( r ) => `${r.label ?? ''} ${range( r )}`.trim()).join( '；' )}`;
  const lines = [
    `${body}，材料另計，實際以師傅現場報價為準（參考行情${c.price_as_of ? `，${c.price_as_of} 整理` : ''}）。`,
  ];
  if ( c.price_note ) {
    lines.push( c.price_note );
  }
  if ( c.price_onsite ) {
    lines.push( c.price_onsite );
  }
  return lines;
}
