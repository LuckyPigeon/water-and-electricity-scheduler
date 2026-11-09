// 師傅：最近 14 天的單（M-11）：完工的單、接過後被取消的單，旁邊可以「回報問題」
// 能不能回報以資料庫 dispute_window 為準（回報頁會再檢查一次）
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { slotText } from '../../lib/format';
import { useCategories } from '../../lib/refData';
import { supabase } from '../../lib/supabase';

interface Row {
  id: string;
  category: string;
  district: string;
  slot_start: string;
  slot_end: string;
  status: string;
  estimate_only: boolean;
  completed_at: string | null;
  cancelled_at: string | null;
}

const DAYS = 14;

export default function MasterRecent() {
  const { me } = useAuth();
  const categories = useCategories();
  const [ rows, setRows ] = useState<Row[]>();
  const [ error, setError ] = useState<string>();

  useEffect(() => {
    const since = new Date( Date.now() - DAYS * 86400_000 ).toISOString();
    supabase.from( 'orders' )
      .select( 'id, category, district, slot_start, slot_end, status, estimate_only, completed_at, cancelled_at' )
      .eq( 'assigned_master_id', me.id ).in( 'status', [ 'completed', 'cancelled' ])
      .or( `completed_at.gte.${since},cancelled_at.gte.${since}` )
      .order( 'slot_start', { ascending: false })
      .then(({ data, error: e }) => ( e ? setError( e.message ) : setRows( data as Row[])));
  }, [ me.id ]);

  const catName = ( code: string ) => categories.data?.find(( c ) => c.code === code )?.name ?? code;
  const statusText = ( r: Row ) => {
    if ( r.status === 'cancelled' ) {
      return '已取消';
    }
    return r.estimate_only ? '只估價，未施工' : '已完工';
  };

  return (
    <div className="page">
      <Link to="/master" className="link-btn">‹ 師傅專區</Link>
      <h1>最近 { DAYS } 天的單</h1>
      <p className="muted small">完工或取消後 { DAYS } 天內，遇到案主拒付、現場狀況不符、安全疑慮等問題，可以回報給平台。</p>
      { error && <p className="err">{ error }</p> }
      { !rows && !error && <p className="muted">載入中…</p> }
      { rows?.length === 0 && <p className="muted">最近 { DAYS } 天沒有完工或取消的單。</p> }
      <ul className="list">
        { rows?.map(( r ) => (
          <li key={ r.id } className="list-item">
            <div>
              <strong>{ catName( r.category )}｜{ r.district }</strong>
              <div className="small">{ slotText( r.slot_start, r.slot_end )}</div>
              <div className="small muted">{ statusText( r )}</div>
            </div>
            <Link className="btn small-btn" to={ `/orders/${r.id}/report` }>回報問題</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
