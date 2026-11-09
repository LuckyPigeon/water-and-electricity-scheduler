// 後台：出車補償（A-02 L2）
// - 某月份（依取消時間，台北）已請款確定的補償：已請款 $300、類型正當或案主失聯、應補償金額 > 0
// - 每位師傅的金額與轉帳資料；轉帳後標記「已匯款」（記下當時的金額，之後金額有變會提示）
// - 預設看上個月（這個月 15 日要匯的）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import {
  adminCompMarkPaid, adminCompMonth, mdText, monthText, type CompMaster, type CompMonth,
} from '../../lib/feedback';
import { shortTime, taipeiDate, taipeiParts } from '../../lib/format';
import { CANCEL_TYPE_LABEL, type CancelType } from '../../lib/route';

// 'YYYY-MM-01' 加減幾個月
function addMonths( month: string, n: number ): string {
  const y = Number( month.slice( 0, 4 ));
  const m = Number( month.slice( 5, 7 )) - 1 + n;
  const d = new Date( Date.UTC( y, m, 1 ));
  return d.toISOString().slice( 0, 10 );
}

export default function AdminComp() {
  const { me } = useAuth();
  const [ month, setMonth ] = useState(() => addMonths( `${taipeiDate( 0 ).slice( 0, 7 )}-01`, -1 ));
  const [ data, setData ] = useState<CompMonth>();
  const [ error, setError ] = useState<string>();

  const load = useCallback( async () => {
    setError( undefined );
    try {
      setData( await adminCompMonth( month ));
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    }
  }, [ month ]);
  useEffect(() => {
    const t = setTimeout( load, 0 );
    return () => clearTimeout( t );
  }, [ load ]);

  if ( me.role !== 'admin' ) {
    return (
      <div className="page">
        <h2>只有管理者可以看</h2>
        <Link to="/">回首頁</Link>
      </div>
    );
  }

  return (
    <div className="page wide">
      <Link to="/admin" className="link-btn">‹ 後台</Link>
      <h1>出車補償</h1>
      <div className="admin-head">
        <button type="button" className="btn small-btn" onClick={() => setMonth( addMonths( month, -1 ))}>‹ 上個月</button>
        <strong>{ monthText( month )}</strong>
        <button type="button" className="btn small-btn" onClick={() => setMonth( addMonths( month, 1 ))}>下個月 ›</button>
      </div>
      { error && <p className="err">{ error }</p> }
      { !data && !error && <p className="muted">載入中…</p> }
      { data && data.month === month && (
        <>
          <p>
            總額 <strong>${ data.total }</strong>，預計 <strong>{ mdText( data.payout_date )}</strong> 匯款
          </p>
          <p className="muted small">
            只算已請款 $300、取消類型為正當或案主失聯、應補償金額大於 0 的單，依取消時間的月份歸屬。
          </p>
          { data.unmarked > 0 && (
            <p className="notice small">
              這個月還有 { data.unmarked } 筆已請款的取消單沒有標記類型，標記前不會列入。
              <Link to="/admin/cancels">去取消紀錄標記</Link>
            </p>
          )}
          { data.masters.length === 0 && <p className="muted">這個月沒有要補償的單。</p> }
          { data.masters.map(( m ) => <MasterCard key={ m.master_id } m={ m } month={ month } onSaved={ load } /> )}
        </>
      )}
      <button type="button" className="link-btn" onClick={ load }>重新整理</button>
    </div>
  );
}

function MasterCard({ m, month, onSaved }: { m: CompMaster; month: string; onSaved: () => void }) {
  const [ busy, setBusy ] = useState( false );
  const [ msg, setMsg ] = useState<string>();
  const paid = m.paid_at ? taipeiParts( m.paid_at ) : null;

  async function mark( v: boolean ) {
    setBusy( true );
    setMsg( undefined );
    try {
      await adminCompMarkPaid( m.master_id, month, v );
      onSaved();
    } catch ( e ) {
      setMsg( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  return (
    <section className="card admin-order">
      <div className="admin-head">
        <strong>{ m.name ?? '—' }</strong>
        <span className={ `status-tag ${paid ? 's-completed' : 's-dispatched'}` }>
          { paid ? `已匯款 ${paid.m}/${paid.d}` : '未匯款' }
        </span>
      </div>
      <div><strong>${ m.amount }</strong><span className="small muted">（{ m.count } 筆）</span></div>
      { m.account_no
        ? <div className="small">轉帳：{ m.bank_code }　{ m.account_no }　戶名 { m.account_name }</div>
        : <div className="small warn-text">還沒填轉帳資料</div> }
      { paid && m.paid_amount !== m.amount && (
        <div className="notice small">
          標記已匯款時是 ${ m.paid_amount }，之後金額改成 ${ m.amount }，請確認差額。
        </div>
      )}
      <table className="mini-table">
        <tbody>
          { m.orders.map(( o ) => (
            <tr key={ o.order_id }>
              <td>#{ o.order_id.slice( 0, 8 ).toUpperCase()}</td>
              <td>{ shortTime( o.cancelled_at )}</td>
              <td>{ CANCEL_TYPE_LABEL[ o.cancel_type as CancelType ] ?? o.cancel_type }</td>
              <td>${ o.amount }</td>
              <td>{ o.fee_disputed && <span className="warn-text">案主對 $300 有異議（未結案）</span> }</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        { paid ? (
          <button type="button" className="btn small-btn" disabled={ busy } onClick={() => mark( false )}>取消已匯款標記</button>
        ) : (
          <button type="button" className="btn small-btn" disabled={ busy } onClick={() => mark( true )}>標記已匯款</button>
        )}
        { paid && m.paid_amount !== m.amount && (
          <button type="button" className="btn small-btn" disabled={ busy } onClick={() => mark( true )}
            style={{ marginLeft: 8 }}>
            以目前金額重新標記
          </button>
        )}
        { msg && <span className="small err">　{ msg }</span> }
      </div>
    </section>
  );
}
