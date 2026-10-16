// 師傅首頁：待回覆的派單、已接的單、設定入口
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { hhmm, shortTime, slotText, taipeiDate } from '../../lib/format';
import { useCategories } from '../../lib/refData';
import { supabase } from '../../lib/supabase';

interface Row {
  id: string;
  category: string;
  district: string;
  slot_start: string;
  slot_end: string;
  status: string;
  master_cancelled_at: string | null;
  eta: string | null;
}

export default function MasterHome() {
  const { me } = useAuth();
  const categories = useCategories();
  const [ offers, setOffers ] = useState<( Row & { deadline_at: string | null })[]>();
  const [ accepted, setAccepted ] = useState<Row[]>();
  const [ hasProfile, setHasProfile ] = useState<boolean>();
  const [ error, setError ] = useState<string>();

  useEffect(() => {
    const cols = 'id, category, district, slot_start, slot_end, status, master_cancelled_at, eta';
    ( async () => {
      const [ p, o, a ] = await Promise.all([
        supabase.from( 'master_profiles' ).select( 'user_id' ).eq( 'user_id', me.id ).maybeSingle(),
        supabase.from( 'dispatch_offers' ).select( 'order_id, deadline_at' ).eq( 'master_id', me.id ).eq( 'response', 'pending' ),
        supabase.from( 'orders' ).select( cols ).eq( 'assigned_master_id', me.id ).in( 'status', [ 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress' ])
          .gte( 'slot_end', new Date().toISOString()).order( 'slot_start' ),
      ]);
      if ( p.error || o.error || a.error ) {
        throw new Error(( p.error ?? o.error ?? a.error )!.message );
      }
      setHasProfile( Boolean( p.data ));
      setAccepted( a.data as Row[]);
      const ids = ( o.data ?? []).map(( x ) => x.order_id );
      if ( !ids.length ) {
        return setOffers([]);
      }
      const { data, error: e } = await supabase.from( 'orders' ).select( cols ).in( 'id', ids ).eq( 'status', 'dispatched' )
        .eq( 'assigned_master_id', me.id ).order( 'slot_start' );
      if ( e ) {
        throw new Error( e.message );
      }
      const deadlineOf = ( id: string ) => o.data!.find(( x ) => x.order_id === id )?.deadline_at ?? null;
      setOffers(( data as Row[]).map(( r ) => ({ ...r, deadline_at: deadlineOf( r.id )})));
    })().catch(( e: Error ) => setError( e.message ));
  }, [ me.id ]);

  const catName = ( code: string ) => categories.data?.find(( c ) => c.code === code )?.name ?? code;

  if ( me.role !== 'master' && me.role !== 'admin' ) {
    return (
      <div className="page">
        <h2>師傅專區</h2>
        <p className="muted">這個帳號還不是師傅，請聯絡管理者開通。</p>
        <Link to="/">回首頁</Link>
      </div>
    );
  }

  return (
    <div className="page">
      <Link to="/" className="link-btn">‹ 首頁</Link>
      <h1>師傅專區</h1>
      { error && <p className="err">{ error }</p> }
      { hasProfile === false && (
        <p className="geo-warn">還沒有填師傅設定，填好服務區域、技能、出發地點與可接時段後才會收到派單。</p>
      )}
      <div className="pick-row">
        <Link className="btn primary" to={ `/master/route?date=${taipeiDate( 0 )}` }>今日路線</Link>
        <Link className="btn" to={ `/master/route?date=${taipeiDate( 1 )}` }>明日路線</Link>
      </div>
      <div className="pick-row">
        <Link className="btn" to="/master/settings">師傅設定</Link>
        <Link className="btn" to="/master/jobs">私人行程</Link>
      </div>

      <h2>待回覆的派單</h2>
      { !offers && <p className="muted">載入中…</p> }
      { offers?.length === 0 && <p className="muted">目前沒有待回覆的派單。</p> }
      <ul className="list">
        { offers?.map(( o ) => (
          <li key={ o.id }>
            <Link className="list-item link" to={ `/offers/${o.id}` }>
              <div>
                <strong>{ catName( o.category )}｜{ o.district }</strong>
                <div className="small">{ slotText( o.slot_start, o.slot_end )}</div>
                { o.deadline_at && <div className="small warn-text">請在 { shortTime( o.deadline_at )} 前回覆</div> }
              </div>
              <span aria-hidden>›</span>
            </Link>
          </li>
        ))}
      </ul>

      <h2>已接的單</h2>
      { !accepted && <p className="muted">載入中…</p> }
      { accepted?.length === 0 && <p className="muted">目前沒有已接的單。</p> }
      <ul className="list">
        { accepted?.map(( o ) => (
          <li key={ o.id }>
            <Link className="list-item link" to={ `/offers/${o.id}` }>
              <div>
                <strong>{ catName( o.category )}｜{ o.district }</strong>
                <div className="small">{ slotText( o.slot_start, o.slot_end )}</div>
                { o.eta && <div className="small">預計 { hhmm( o.eta )} 抵達{ o.status === 'in_progress' ? '（施工中）' : '' }</div> }
                { o.master_cancelled_at && <div className="small warn-text">已回報無法前往</div> }
              </div>
              <span aria-hidden>›</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="muted small">確切路線與抵達時間會在前一晚 21:00 後排好並通知你。</p>
    </div>
  );
}
