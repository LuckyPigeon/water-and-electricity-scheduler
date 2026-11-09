// 後台：取消紀錄（A-02）
// - 近 30 天取消的訂單：誰取消、原因、收費、預約時段
// - 異常旗標（手動檢視即可）：現場取消（時段開始後）、21:00 後取消、同一位師傅被取消比例偏高、同一組師傅＋案主重複取消
// - 標記取消類型（正當／可疑／案主失聯／師傅取消）與應補償師傅金額 cancel_comp_due
// - L2：選正當／案主失聯時金額預填 $220（設定 cancel_comp_default；免費取消的單預填 0），選可疑預填 0，仍可手動改
//   已請款確定的金額會列入「出車補償」每月彙總
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { adminCompSettings } from '../../lib/feedback';
import { shortTime, slotText } from '../../lib/format';
import {
  adminCancelList, adminMarkCancel, CANCEL_TYPE_LABEL, type CancelRow, type CancelType,
} from '../../lib/route';

type Filter = 'flagged' | 'unmarked' | 'all';

export default function AdminCancels() {
  const { me } = useAuth();
  const [ rows, setRows ] = useState<CancelRow[]>();
  const [ error, setError ] = useState<string>();
  const [ filter, setFilter ] = useState<Filter>( 'all' );
  const [ compDefault, setCompDefault ] = useState<number>();

  const load = useCallback( async () => {
    setError( undefined );
    try {
      setRows( await adminCancelList( 30 ));
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    }
  }, []);
  useEffect(() => {
    const t = setTimeout( load, 0 );
    return () => clearTimeout( t );
  }, [ load ]);
  useEffect(() => {
    adminCompSettings().then(( s ) => setCompDefault( s.cancel_comp_default ), () => setCompDefault( undefined ));
  }, []);

  if ( me.role !== 'admin' ) {
    return (
      <div className="page">
        <h2>只有管理者可以看</h2>
        <Link to="/">回首頁</Link>
      </div>
    );
  }

  const shown = ( rows ?? []).filter(( r ) => {
    if ( filter === 'flagged' ) {
      return flagsOf( r ).length > 0;
    }
    if ( filter === 'unmarked' ) {
      return !r.cancel_type;
    }
    return true;
  });

  return (
    <div className="page wide">
      <Link to="/admin" className="link-btn">‹ 後台</Link>
      <h1>取消紀錄</h1>
      <p className="muted small">
        近 30 天。標記正當／案主失聯會預填應補償師傅 ${ compDefault ?? 220 }（免費取消預填 0）、可疑預填 0，可以手動改；
        已請款 $300 的單會列入<Link to="/admin/comp">出車補償</Link>每月彙總。
      </p>
      <div className="chips" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        {([[ 'all', '全部' ], [ 'flagged', '有異常旗標' ], [ 'unmarked', '未標記' ]] as [ Filter, string ][]).map(([ k, l ]) => (
          <button key={ k } type="button" className={ filter === k ? 'chip selected' : 'chip' } onClick={() => setFilter( k )}>
            { l }
          </button>
        ))}
      </div>
      <button type="button" className="link-btn" onClick={ load }>重新整理</button>
      { error && <p className="err">{ error }</p> }
      { !rows && !error && <p className="muted">載入中…</p> }
      { rows && shown.length === 0 && <p className="muted">沒有符合的取消紀錄。</p> }
      { shown.map(( r ) => <CancelCard key={ r.order_id } row={ r } compDefault={ compDefault } onSaved={ load } /> )}
    </div>
  );
}

function flagsOf( r: CancelRow ): string[] {
  const f: string[] = [];
  if ( r.cancelled_by !== 'customer' ) {
    return f; // 系統自動撤單（沒有師傅能接、案主沒回覆）不看異常
  }
  if ( r.in_slot ) {
    f.push( '時段開始後取消（現場取消）' );
  } else if ( r.late ) {
    f.push( '前一晚 21:00 後取消' );
  }
  if ( r.master_id && r.master_accepted >= 3 && r.master_cancelled / r.master_accepted >= 0.3 ) {
    f.push( `師傅被取消率偏高（${r.master_cancelled}/${r.master_accepted}）` );
  }
  if ( r.master_id && r.pair_count >= 2 ) {
    f.push( `同一組師傅＋案主取消 ${r.pair_count} 次` );
  }
  return f;
}

// 選類型時預填應補償金額（A-02 L2）：正當／案主失聯 → 有收 $300 才帶預設值，免費取消帶 0；可疑 → 0；
// 師傅取消、未標記 → 不動。已經標過的單改類型也會重新預填，存檔前可以手動改
function prefillComp( type: CancelType | '', fee: number | null, compDefault: number | undefined ): string | undefined {
  if ( type === 'legit' || type === 'customer_unreachable' ) {
    if ( !fee ) {
      return '0';
    }
    return compDefault === undefined ? undefined : String( compDefault );
  }
  if ( type === 'suspicious' ) {
    return '0';
  }
  return undefined;
}

function CancelCard({ row: r, compDefault, onSaved }: {
  row: CancelRow; compDefault: number | undefined; onSaved: () => void;
}) {
  const [ type, setType ] = useState<CancelType | ''>( r.cancel_type ?? '' );
  const [ comp, setComp ] = useState( r.cancel_comp_due == null ? '' : String( r.cancel_comp_due ));
  const [ busy, setBusy ] = useState( false );
  const [ msg, setMsg ] = useState<string>();
  const unable = r.cancelled_by === 'master_unable';
  const cancelledBy = unable ? '師傅無法前往' : r.cancelled_by === 'customer' ? '案主取消' : '系統自動撤單';
  const flags = flagsOf( r );
  const dirty = type !== ( r.cancel_type ?? '' ) || comp !== ( r.cancel_comp_due == null ? '' : String( r.cancel_comp_due ));

  async function save() {
    setBusy( true );
    setMsg( undefined );
    try {
      await adminMarkCancel( r.order_id, type || null, comp === '' ? null : Number( comp ));
      setMsg( '已儲存' );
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
        <strong>{ r.category }｜{ r.district }</strong>
        <span className="status-tag s-cancelled">{ r.cancel_fee ? `收 $${r.cancel_fee}` : '免費' }</span>
      </div>
      <div className="small">{ slotText( r.slot_start, r.slot_end )}　#{ r.order_id.slice( 0, 8 ).toUpperCase()}</div>
      <div className="small muted">
        { shortTime( r.cancelled_at )} { cancelledBy }
        　案主：{ r.customer_name ?? '—' }{ r.master_id && `　師傅：${r.master_name ?? '—'}` }
      </div>
      <div className="small">原因：{ r.cancel_reason ?? '—' }</div>
      { flags.length > 0 && <div className="notice small">⚠ { flags.join( '；' )}</div> }
      { unable ? (
        <div className="small">{ CANCEL_TYPE_LABEL.master_cancelled }｜應補償師傅 <strong>$0</strong></div>
      ) : (
        <>
          <div className="field two-col" style={{ marginTop: 4 }}>
            <div>
              <label>取消類型</label>
              <select className="input" value={ type } onChange={( e ) => {
                const v = e.target.value as CancelType | '';
                setType( v );
                const c = prefillComp( v, r.cancel_fee, compDefault );
                if ( c !== undefined ) {
                  setComp( c );
                }
              }}>
                <option value="">未標記</option>
                { Object.entries( CANCEL_TYPE_LABEL ).map(([ k, l ]) => <option key={ k } value={ k }>{ l }</option> )}
              </select>
            </div>
            <div>
              <label>應補償師傅（元）</label>
              <input className="input" type="number" inputMode="numeric" min={ 0 } value={ comp } placeholder="例：220"
                onChange={( e ) => setComp( e.target.value )} />
            </div>
          </div>
          <div>
            <button type="button" className="btn" disabled={ busy || !dirty } onClick={ save }>{ busy ? '儲存中…' : '儲存標記' }</button>
            { msg && <span className="small">　{ msg }</span> }
          </div>
        </>
      )}
    </section>
  );
}
