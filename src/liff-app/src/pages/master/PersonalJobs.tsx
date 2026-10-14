// 私人行程（M-02）：只佔用時段，不參與排程；沒填地點時，派單估算與排程前後各加 30 分鐘交通緩衝
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { addDays, taipeiNow } from '../../lib/booking';
import { taipeiParts } from '../../lib/format';
import { geocodeAddress } from '../../lib/geocode';
import { supabase } from '../../lib/supabase';

interface Job {
  id: number;
  job_start: string;
  job_end: string;
  lat: number | null;
  note: string | null;
}

export default function PersonalJobs() {
  const { me } = useAuth();
  const [ jobs, setJobs ] = useState<Job[]>();
  const [ error, setError ] = useState<string>();
  const today = taipeiNow().date;
  const [ date, setDate ] = useState( addDays( today, 1 ));
  const [ start, setStart ] = useState( '09:00' );
  const [ end, setEnd ] = useState( '10:00' );
  const [ address, setAddress ] = useState( '' );
  const [ note, setNote ] = useState( '' );
  const [ saving, setSaving ] = useState( false );

  const load = useCallback(() => {
    supabase
      .from( 'master_personal_jobs' )
      .select( 'id, job_start, job_end, lat, note' )
      .eq( 'master_id', me.id )
      .gte( 'job_end', new Date().toISOString())
      .order( 'job_start' )
      .then(({ data, error: e }) => {
        if ( e ) {
          setError( e.message );
        } else {
          setJobs( data as Job[]);
        }
      });
  }, [ me.id ]);
  useEffect( load, [ load ]);

  async function add() {
    setError( undefined );
    if ( end <= start ) {
      setError( '結束時間要晚於開始時間' );
      return;
    }
    setSaving( true );
    try {
      let lat: number | null = null;
      let lng: number | null = null;
      if ( address.trim()) {
        const r = await geocodeAddress( address.trim());
        lat = r.lat;
        lng = r.lng;
      }
      const { error: e } = await supabase.from( 'master_personal_jobs' ).insert({
        master_id: me.id,
        job_start: `${date}T${start}:00+08:00`,
        job_end: `${date}T${end}:00+08:00`,
        lat,
        lng,
        note: [ note.trim(), address.trim() && `地點：${address.trim()}` ].filter( Boolean ).join( '｜' ) || null,
      });
      if ( e ) {
        throw new Error( '新增失敗：' + e.message );
      }
      setNote( '' );
      setAddress( '' );
      load();
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    } finally {
      setSaving( false );
    }
  }

  async function remove( id: number ) {
    const { error: e } = await supabase.from( 'master_personal_jobs' ).delete().eq( 'id', id );
    if ( e ) {
      setError( '刪除失敗：' + e.message );
    } else {
      load();
    }
  }

  return (
    <div className="page">
      <Link to="/master" className="link-btn">‹ 師傅首頁</Link>
      <h1>私人行程</h1>
      <p className="muted small">
        自己接的案子或私事。這段時間系統不會派單給你（只佔時段，不幫你排順序）。沒填地點時，前後各多留 30 分鐘交通時間。
      </p>

      <section className="card">
        <div className="field" style={{ marginTop: 0 }}>
          <label>日期</label>
          <input className="input" type="date" value={ date } min={ today } onChange={( e ) => setDate( e.target.value )} />
        </div>
        <div className="field two-col">
          <div>
            <label>開始</label>
            <input className="input" type="time" value={ start } onChange={( e ) => setStart( e.target.value )} />
          </div>
          <div>
            <label>結束</label>
            <input className="input" type="time" value={ end } onChange={( e ) => setEnd( e.target.value )} />
          </div>
        </div>
        <div className="field">
          <label>地點（選填）</label>
          <input className="input" value={ address } placeholder="例：台中市南屯區公益路二段51號"
            onChange={( e ) => setAddress( e.target.value )} />
        </div>
        <div className="field">
          <label>備註（選填）</label>
          <input className="input" value={ note } onChange={( e ) => setNote( e.target.value )} />
        </div>
        { error && <p className="field-error">{ error }</p> }
        <button type="button" className="btn primary block" onClick={ add } disabled={ saving }>
          { saving ? '新增中…' : '新增私人行程' }
        </button>
      </section>

      <h2>之後的行程</h2>
      { !jobs && <p className="muted">載入中…</p> }
      { jobs?.length === 0 && <p className="muted">目前沒有私人行程。</p> }
      <ul className="list">
        { jobs?.map(( j ) => {
          const s = taipeiParts( j.job_start );
          const e = taipeiParts( j.job_end );
          return (
            <li key={ j.id } className="list-item">
              <div>
                <strong>{ s.m }/{ s.d }（{ s.wd }）{ s.time }–{ e.time }</strong>
                <div className="muted small">{ j.note || ( j.lat == null ? '未填地點' : '' )}</div>
              </div>
              <button type="button" className="btn small-btn" onClick={() => remove( j.id )}>刪除</button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
