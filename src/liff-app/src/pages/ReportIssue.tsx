// 回報問題 /orders/:id/report（C-13 案主、M-11 師傅；L2 最小版）
// - 案主：完工後 14 天內；取消且被收 $300 的單從取消時間起算 14 天（只能選跟取消有關的分類）
// - 師傅：自己完工的單、接過後被取消的單，一樣 14 天
// - 分類必選、文字必填（最多 500 字）、照片最多 6 張（可引用自己的評價照片）；照片只有上傳者與平台看得到
// - 送出後推播管理者；被回報的一方不會收到通知（回應頁屬 Patch 2）
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import PhotoPicker from '../components/PhotoPicker';
import { feedbackState, REPORT_PHOTO_MAX, REPORT_TEXT_MAX, reportIssue, type FeedbackState } from '../lib/feedback';
import { slotText, taipeiParts } from '../lib/format';
import { signedUrls } from '../lib/media';
import { supabase } from '../lib/supabase';

interface Order {
  id: string;
  slot_start: string;
  slot_end: string;
  district: string;
}

export default function ReportIssue() {
  const { id } = useParams();
  const [ order, setOrder ] = useState<Order | null>();
  const [ state, setState ] = useState<FeedbackState | null>();
  const [ error, setError ] = useState<string>();
  const [ type, setType ] = useState<string>();
  const [ text, setText ] = useState( '' );
  const [ quoted, setQuoted ] = useState<string[]>([]); // 引用的評價照片
  const [ quotedUrls, setQuotedUrls ] = useState<Record<string, string>>({});
  const [ photos, setPhotos ] = useState<string[]>([]);
  const [ uploading, setUploading ] = useState( false );
  const [ busy, setBusy ] = useState( false );
  const [ done, setDone ] = useState( false );
  const onPhotos = useCallback(( p: string[], u: boolean ) => {
    setPhotos( p );
    setUploading( u );
  }, []);

  useEffect(() => {
    ( async () => {
      const o = await supabase.from( 'orders' ).select( 'id, slot_start, slot_end, district' ).eq( 'id', id! ).maybeSingle();
      if ( o.error && o.error.code !== '22P02' ) {
        throw new Error( '載入失敗，請稍後再試' );
      }
      setOrder(( o.data as Order ) ?? null );
      if ( !o.data ) {
        return;
      }
      const s = await feedbackState( id! );
      setState( s );
      const reviewPhotos = s?.my_review?.photo_paths ?? [];
      if ( reviewPhotos.length ) {
        setQuotedUrls( await signedUrls( reviewPhotos ).catch(() => ({})));
      }
    })().catch(( e: Error ) => setError( e.message ));
  }, [ id ]);

  if ( error ) {
    return <div className="page"><p className="err">{ error }</p></div>;
  }
  if ( order === undefined || ( order && state === undefined )) {
    return <div className="center muted">載入中…</div>;
  }
  const back = state?.dispute?.role === 'master' ? '/master/recent' : `/orders/${id}`;
  if ( !order || !state?.dispute ) {
    return (
      <div className="page">
        <h2>這筆預約目前不能回報問題</h2>
        <p className="muted">可能已超過回報期限（完工或取消後 14 天），或這筆預約不需要回報。</p>
        <Link to={ order ? back : '/' }>返回</Link>
      </div>
    );
  }

  const w = state.dispute;
  const u = taipeiParts( w.until );
  const reviewPhotos = state.my_review?.photo_paths ?? [];
  const room = REPORT_PHOTO_MAX - quoted.length;
  const canSend = Boolean( type ) && text.trim().length > 0 && !uploading && !busy;

  async function send() {
    setBusy( true );
    setError( undefined );
    try {
      const r = await reportIssue( id!, type!, text, [ ...quoted, ...photos ]);
      if ( r.outcome !== 'created' ) {
        throw new Error( '已超過回報期限，無法送出' );
      }
      setDone( true );
    } catch ( e ) {
      setError( e instanceof Error ? e.message : String( e ));
    } finally {
      setBusy( false );
    }
  }

  if ( done ) {
    return (
      <div className="page">
        <div className="done-icon">✓</div>
        <h1 className="center-text">已收到您的回報</h1>
        <p className="center-text muted">平台會盡快與您聯繫。</p>
        <Link className="btn primary block" to={ back }>返回</Link>
      </div>
    );
  }

  return (
    <div className="page">
      <Link to={ back } className="link-btn">‹ 返回</Link>
      <h1>回報問題</h1>
      <p className="small">平台會以 LINE 官方帳號跟您聯繫，協助追蹤處理。</p>
      <p className="muted small">
        { slotText( order.slot_start, order.slot_end )}｜{ order.district }｜#{ order.id.slice( 0, 8 ).toUpperCase()}
        <br />{ u.m }/{ u.d } 前可以回報。
      </p>

      <section className="field">
        <label>發生了什麼問題？</label>
        <div className="chips" style={{ gridTemplateColumns: '1fr' }}>
          { state.dispute_types.map(( t ) => (
            <button key={ t.code } type="button" className={ type === t.code ? 'chip selected' : 'chip' }
              aria-pressed={ type === t.code } onClick={() => setType( t.code )}>
              { t.label }
            </button>
          ))}
        </div>
      </section>

      <section className="field">
        <label htmlFor="report-text">說明</label>
        <textarea id="report-text" className="input" rows={ 4 } maxLength={ REPORT_TEXT_MAX } value={ text }
          placeholder="例：施工完隔兩天，接頭又開始滴水" onChange={( e ) => setText( e.target.value )} />
        <p className="muted small" style={{ margin: '4px 0 0' }}>{ text.length }/{ REPORT_TEXT_MAX }</p>
      </section>

      { reviewPhotos.length > 0 && (
        <section className="field">
          <label>引用評價照片 <span className="muted small">（點選要附上的）</span></label>
          <div className="media-grid">
            { reviewPhotos.map(( p ) => {
              const on = quoted.includes( p );
              return (
                <button key={ p } type="button" className={ `tile quote-tile ${on ? 'on' : ''}` } aria-pressed={ on }
                  disabled={ !on && quoted.length + photos.length >= REPORT_PHOTO_MAX }
                  onClick={() => setQuoted(( xs ) => ( on ? xs.filter(( x ) => x !== p ) : [ ...xs, p ]))}>
                  { quotedUrls[ p ] ? <img className="thumb" src={ quotedUrls[ p ]} alt="" /> : <div className="thumb placeholder">📷</div> }
                  { on && <span className="quote-check">✓</span> }
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section className="field">
        <PhotoPicker max={ room } onChange={ onPhotos } />
        <p className="muted small" style={{ margin: '4px 0 0' }}>
          選填，連同引用的評價照片最多 { REPORT_PHOTO_MAX } 張；照片只有您與平台看得到。
        </p>
      </section>

      { error && <p className="err">{ error }</p> }
      <button type="button" className="btn primary block" disabled={ !canSend } onClick={ send }>
        { busy ? '送出中…' : uploading ? '照片上傳中…' : !type ? '請選擇問題類型' : !text.trim() ? '請寫下發生了什麼事' : '送出回報' }
      </button>
    </div>
  );
}
