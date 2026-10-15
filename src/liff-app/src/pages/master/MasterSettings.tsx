// 師傅設定（M-01）：服務區域、技能、出發地點、真實聯絡地址、手機、每週可接時段、暫停接單
// 派單只會派給「資料完整（出發地點、真實聯絡地址）、接單中、區域＋技能＋時段都符合」的師傅
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { geocodeAddress } from '../../lib/geocode';
import { useCategories, useServiceAreas, useTimeSlots } from '../../lib/refData';
import { supabase } from '../../lib/supabase';

const WEEK = [ 1, 2, 3, 4, 5, 6, 0 ]; // 週一排最前面
const WD = [ '日', '一', '二', '三', '四', '五', '六' ];

interface Form {
  districts: string[];
  skills: string[];
  startAddress: string;
  start?: { lat: number; lng: number; formatted: string };
  businessAddress: string;
  phone: string;
  accepting: boolean;
  weekly: Set<string>; // `${weekday}:${slot_code}`
}

const toggle = ( xs: string[], x: string ) => ( xs.includes( x ) ? xs.filter(( v ) => v !== x ) : [ ...xs, x ]);

export default function MasterSettings() {
  const { me } = useAuth();
  const areas = useServiceAreas();
  const categories = useCategories();
  const slots = useTimeSlots();
  const [ form, setForm ] = useState<Form>();
  const [ loadError, setLoadError ] = useState<string>();
  const [ saving, setSaving ] = useState( false );
  const [ locating, setLocating ] = useState( false );
  const [ msg, setMsg ] = useState<{ ok: boolean; text: string }>();

  const allowed = me.role === 'master' || me.role === 'admin';

  useEffect(() => {
    if ( !allowed ) {
      return;
    }
    Promise.all([
      supabase.from( 'master_profiles' ).select( '*' ).eq( 'user_id', me.id ).maybeSingle(),
      supabase.from( 'master_weekly_slots' ).select( 'weekday, slot_code' ).eq( 'master_id', me.id ),
      supabase.from( 'users' ).select( 'phone' ).eq( 'id', me.id ).single(),
    ]).then(([ p, w, u ]) => {
      if ( p.error || w.error || u.error ) {
        setLoadError(( p.error ?? w.error ?? u.error )!.message );
        return;
      }
      const mp = p.data;
      setForm({
        districts: mp?.service_districts ?? [],
        skills: mp?.skills ?? [],
        startAddress: mp?.start_address ?? '',
        start: mp?.start_lat != null ? { lat: mp.start_lat, lng: mp.start_lng, formatted: mp.start_address ?? '' } : undefined,
        businessAddress: mp?.business_address ?? '',
        phone: u.data?.phone ?? '',
        accepting: mp?.is_accepting ?? true,
        weekly: new Set(( w.data ?? []).map(( r ) => `${r.weekday}:${r.slot_code}` )),
      });
    });
  }, [ allowed, me.id ]);

  if ( !allowed ) {
    return (
      <div className="page">
        <h2>師傅設定</h2>
        <p className="muted">這個帳號還不是師傅。請把畫面上的名稱告訴管理者，開通後重新開啟這頁。</p>
        <Link to="/">回首頁</Link>
      </div>
    );
  }
  if ( loadError ) {
    return <div className="page"><p className="err">{ loadError }</p></div>;
  }
  if ( !form || !areas.data || !categories.data || !slots.data ) {
    return <div className="center muted">載入中…</div>;
  }

  const slotList = slots.data;
  const set = ( patch: Partial<Form> ) => {
    setForm({ ...form, ...patch });
    setMsg( undefined );
  };

  async function locateStart() {
    if ( !form!.startAddress.trim()) {
      return;
    }
    setLocating( true );
    try {
      const r = await geocodeAddress( form!.startAddress.trim());
      set({ start: { lat: r.lat, lng: r.lng, formatted: r.formatted_address }});
    } catch ( e ) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String( e )});
    } finally {
      setLocating( false );
    }
  }

  async function save() {
    setSaving( true );
    setMsg( undefined );
    try {
      // 出發地點有填但還沒確認位置：儲存時自動把地址轉成座標（不用先按「確認位置」）
      let start = form!.start;
      let startError: string | undefined;
      if ( !start && form!.startAddress.trim()) {
        try {
          const r = await geocodeAddress( form!.startAddress.trim());
          start = { lat: r.lat, lng: r.lng, formatted: r.formatted_address };
          setForm(( f ) => f && { ...f, start });
        } catch ( e ) {
          startError = e instanceof Error ? e.message : String( e );
        }
      }
      const problems = [
        form!.districts.length === 0 && '請選擇服務區域',
        form!.skills.length === 0 && '請選擇技能',
        !start && ( startError ? `出發地點找不到（${startError}）` : '請填寫出發地點' ),
        !form!.businessAddress.trim() && '請填寫真實聯絡地址',
        form!.weekly.size === 0 && '請勾選可接時段',
      ].filter( Boolean ) as string[];

      const { error: pErr } = await supabase.from( 'master_profiles' ).upsert({
        user_id: me.id,
        service_districts: form!.districts,
        skills: form!.skills,
        start_address: start?.formatted ?? ( form!.startAddress.trim() || null ),
        start_lat: start?.lat ?? null,
        start_lng: start?.lng ?? null,
        business_address: form!.businessAddress.trim() || null,
        is_accepting: form!.accepting,
      });
      if ( pErr ) {
        throw new Error( '儲存設定失敗：' + pErr.message );
      }

      const { error: uErr } = await supabase.from( 'users' ).update({ phone: form!.phone.trim() || null }).eq( 'id', me.id );
      if ( uErr ) {
        throw new Error( '儲存手機失敗：' + uErr.message );
      }

      // 每週時段：整批換掉
      const { error: dErr } = await supabase.from( 'master_weekly_slots' ).delete().eq( 'master_id', me.id );
      if ( dErr ) {
        throw new Error( '儲存時段失敗：' + dErr.message );
      }
      const rows = [ ...form!.weekly ].map(( k ) => {
        const [ weekday, slot_code ] = k.split( ':' );
        return { master_id: me.id, weekday: Number( weekday ), slot_code };
      });
      if ( rows.length ) {
        const { error: iErr } = await supabase.from( 'master_weekly_slots' ).insert( rows );
        if ( iErr ) {
          throw new Error( '儲存時段失敗：' + iErr.message );
        }
      }
      setMsg({
        ok: true,
        text: problems.length ? `已儲存。還差：${problems.join( '、' )}，補齊前不會收到派單。` : '已儲存，符合條件的訂單會派給你。',
      });
    } catch ( e ) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String( e )});
    } finally {
      setSaving( false );
    }
  }

  return (
    <div className="page with-footer">
      <Link to="/master" className="link-btn">‹ 師傅首頁</Link>
      <h1>師傅設定</h1>

      <label className="agree" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={ form.accepting } onChange={( e ) => set({ accepting: e.target.checked })} />
        <span>{ form.accepting ? '接單中' : '暫停接單（不會收到新派單）' }</span>
      </label>

      <section className="field">
        <label>服務區域（可多選）</label>
        <div className="chips">
          { areas.data.map(( a ) => (
            <button key={ a.district } type="button"
              className={ form.districts.includes( a.district ) ? 'chip selected' : 'chip' }
              aria-pressed={ form.districts.includes( a.district )}
              onClick={() => set({ districts: toggle( form.districts, a.district )})}>
              { a.district }
            </button>
          ))}
        </div>
      </section>

      <section className="field">
        <label>技能（可多選）</label>
        <div className="chips" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
          { categories.data.map(( c ) => (
            <button key={ c.code } type="button"
              className={ form.skills.includes( c.code ) ? 'chip selected' : 'chip' }
              aria-pressed={ form.skills.includes( c.code )}
              onClick={() => set({ skills: toggle( form.skills, c.code )})}>
              { c.name }
            </button>
          ))}
        </div>
      </section>

      <section className="field">
        <label>每週可接時段</label>
        <table className="week-grid">
          <thead>
            <tr>
              <th />
              { slotList.map(( s ) => <th key={ s.code }>{ s.name }</th> )}
            </tr>
          </thead>
          <tbody>
            { WEEK.map(( wd ) => (
              <tr key={ wd }>
                <th>週{ WD[ wd ]}</th>
                { slotList.map(( s ) => {
                  const k = `${wd}:${s.code}`;
                  const on = form.weekly.has( k );
                  return (
                    <td key={ s.code }>
                      <button type="button" className={ on ? 'cell on' : 'cell' } aria-pressed={ on }
                        aria-label={ `週${WD[ wd ]}${s.name}` }
                        onClick={() => {
                          const w = new Set( form.weekly );
                          if ( on ) {
                            w.delete( k );
                          } else {
                            w.add( k );
                          }
                          set({ weekly: w });
                        }}>
                        { on ? '✓' : '' }
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">臨時有事不能接，到「私人行程」把那段時間佔掉即可。</p>
      </section>

      <section className="field">
        <label>出發地點</label>
        <p className="muted small" style={{ margin: 0 }}>
          每天出門的地方（家或工作室），用來估算車程與排路線。填好地址直接按「儲存設定」也會自動確認位置。
        </p>
        <div className="address-row">
          <input className="input" value={ form.startAddress } placeholder="例：台中市西屯區台灣大道三段99號"
            onChange={( e ) => set({ startAddress: e.target.value, start: undefined })} />
          <button type="button" className="btn small-btn" style={{ marginTop: 8 }} onClick={ locateStart }
            disabled={ locating || !form.startAddress.trim()}>
            { locating ? '…' : '確認位置' }
          </button>
        </div>
        { form.start && <p className="geo-ok">✓ { form.start.formatted }</p> }
      </section>

      <section className="field">
        <label>真實聯絡地址（必填）</label>
        <p className="muted small" style={{ margin: 0 }}>只有平台看得到，案主看不到；發生糾紛時平台才找得到你。</p>
        <input className="input" value={ form.businessAddress } onChange={( e ) => set({ businessAddress: e.target.value })} />
      </section>

      <section className="field">
        <label>手機</label>
        <p className="muted small" style={{ margin: 0 }}>只有平台看得到，平常不會給案主。</p>
        <input className="input" inputMode="tel" value={ form.phone } onChange={( e ) => set({ phone: e.target.value })} />
      </section>

      { msg && <p className={ msg.ok ? 'geo-ok' : 'field-error' }>{ msg.text }</p> }

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={ save } disabled={ saving }>
          { saving ? '儲存中…' : '儲存設定' }
        </button>
      </footer>
    </div>
  );
}
