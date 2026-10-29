// $300 的說明（C-05）：先講用途，不用「預授權」開頭；第一次出現處有「這是什麼？」展開，案主頁面下方有 FAQ
// 一般字級、平靜語氣，不用紅字＋小字
import { IS_MOCK, PLATFORM_FEE, PREAUTH_AMOUNT } from '../lib/payment';

const fee = `$${PLATFORM_FEE}${PLATFORM_FEE === 0 ? '（測試期間免收）' : ''}`;

// 確認頁的 $300 說明＋「這是什麼？」
export function PreauthSummary() {
  return (
    <div className="preauth">
      <div className="preauth-title">出車保障 ${ PREAUTH_AMOUNT }</div>
      <div>
        { '為了保障師傅出車，只有臨時取消（師傅接單後，預約日前一晚 21:00 後取消）或師傅到場聯絡不到您時，' }
        才會收 ${ PREAUTH_AMOUNT }；<strong>正常完工不收</strong>。
      </div>
      <details className="whatis">
        <summary>這是什麼？</summary>
        <p>
          送出預約時，會先在您的信用卡暫時保留 ${ PREAUTH_AMOUNT } 額度（稱為「預授權」），這不是扣款。
          { '正常完工、免費取消、師傅無法前往時，平台都會立即取消這筆保留，不收任何費用。' }
        </p>
        <p>
          市面上師傅到場估價多半收 $300～500 車馬費；這筆保障是讓師傅願意專程跑一趟，案主也不用先付錢。
        </p>
      </details>
      { IS_MOCK && <span className="mock-tag">測試期間為模擬，不會真的鎖定或扣款</span> }
    </div>
  );
}

const FAQ: { q: string; a: string }[] = [
  {
    q: `什麼時候會收 $${PREAUTH_AMOUNT}？`,
    a: '只有兩種情況：① 師傅已接單，您在預約日前一晚 21:00 後（含當天）取消；② 師傅到場後聯絡不到您。' +
      '預約日前一晚 21:00 前取消、還沒有師傅接單、師傅無法前往、正常完工，都不收。',
  },
  {
    q: `銀行傳了 $${PREAUTH_AMOUNT} 的通知，是被扣款了嗎？`,
    a: '不是。那是暫時保留額度（預授權）的通知，部分銀行在保留額度時就會傳簡訊或 App 通知；' +
      '沒有發生上面兩種情況，帳單上不會出現這筆。',
  },
  {
    q: '保留的額度什麼時候釋放？',
    a: '完工或取消後，平台會立即取消這筆保留；額度實際恢復的時間依各家發卡銀行而定。',
  },
  {
    q: '師傅到場估價後，我決定不施工，怎麼收費？',
    a: `不收 $${PREAUTH_AMOUNT}。出車費由師傅現場向您收取，金額由師傅決定；另收媒合完成費 ${fee}。` +
      '師傅會按完工並註明「只估價，未施工」。',
  },
  {
    q: '晚上或假日會比較貴嗎？',
    a: '部分師傅晚上或假日會加收費用，實際以師傅報價為準。施工費由師傅直接向您收取，平台不經手。',
  },
];

// 案主頁面下方的常見問題
export function PreauthFaq() {
  return (
    <section className="field faq">
      <label>常見問題</label>
      { FAQ.map(( f ) => (
        <details key={ f.q }>
          <summary>{ f.q }</summary>
          <p>{ f.a }</p>
        </details>
      ))}
    </section>
  );
}
