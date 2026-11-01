// 評價表單（C-12）：預約內容頁最上面展開；送出前確認一次，送出後不能修改
// 封測期間星數只收集，不顯示給任何一方（師傅看不到）
// 標籤依星數分組（11/1 方案 B）：先選星數才出現標籤；5 星問「哪些地方做得好？」給好的，1～4 星問「哪裡可以更好？」給壞的；
// 換到另一組時清掉已選的標籤
import { useCallback, useState } from 'react';
import {
  GOOD_TAG_COUNT, REVIEW_OUTCOME_TEXT, REVIEW_PHOTO_MAX, REVIEW_TEXT_MAX, submitReview, type FeedbackState,
} from '../lib/feedback';
import PhotoPicker from './PhotoPicker';

const starText = ( n: number ) => '★'.repeat( n ) + '☆'.repeat( 5 - n );

export default function ReviewForm({ orderId, state, onDone }: {
  orderId: string; state: FeedbackState; onDone: () => void;
}) {
  const [ open, setOpen ] = useState( true );
  const [ stars, setStars ] = useState( 0 );
  const [ tags, setTags ] = useState<string[]>([]);
  const [ text, setText ] = useState( '' );
  const [ priv, setPriv ] = useState( '' );
  const [ photos, setPhotos ] = useState<string[]>([]);
  const [ uploading, setUploading ] = useState( false );
  const [ confirming, setConfirming ] = useState( false );
  const [ busy, setBusy ] = useState( false );
  const [ msg, setMsg ] = useState<string>();
  const onPhotos = useCallback(( p: string[], u: boolean ) => {
    setPhotos( p );
    setUploading( u );
  }, []);

  const title = state.estimate_only ? '這次估價經驗如何？' : '這次服務還滿意嗎？';
  const isGood = ( n: number ) => n === 5;
  const group = isGood( stars ) ? state.tags.slice( 0, GOOD_TAG_COUNT ) : state.tags.slice( GOOD_TAG_COUNT );
  const pickStars = ( n: number ) => {
    if ( stars && isGood( n ) !== isGood( stars )) {
      setTags([]);
    }
    setStars( n );
  };
  const toggle = ( t: string ) => setTags(( xs ) => ( xs.includes( t ) ? xs.filter(( x ) => x !== t ) : [ ...xs, t ]));

  async function send() {
    setBusy( true );
    setMsg( undefined );
    try {
      const outcome = await submitReview( orderId, { stars, tags, text, photoPaths: photos, privateFeedback: priv });
      if ( outcome === 'submitted' ) {
        onDone();
        return;
      }
      setMsg( REVIEW_OUTCOME_TEXT[ outcome ]);
      setConfirming( false );
    } catch ( e ) {
      setMsg( e instanceof Error ? e.message : '送出失敗，請稍後再試' );
    } finally {
      setBusy( false );
    }
  }

  if ( !open ) {
    return (
      <button type="button" className="btn block" onClick={() => setOpen( true )}>評價師傅</button>
    );
  }

  if ( confirming ) {
    return (
      <section className="card review-card">
        <h2 style={{ marginTop: 0 }}>確認送出？</h2>
        <p className="review-stars-text">{ starText( stars )} { stars } 星</p>
        { tags.length > 0 && <p className="small">{ tags.join( '、' )}</p> }
        <p className="small">送出後無法修改。</p>
        { msg && <p className="err small">{ msg }</p> }
        <div className="pick-row">
          <button type="button" className="btn" disabled={ busy } onClick={() => setConfirming( false )}>返回修改</button>
          <button type="button" className="btn primary" disabled={ busy } onClick={ send }>
            { busy ? '送出中…' : '確定送出' }
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card review-card">
      <h2 style={{ marginTop: 0 }}>{ title }</h2>
      <div className="review-stars" role="radiogroup" aria-label="星數">
        {[ 1, 2, 3, 4, 5 ].map(( n ) => (
          <button key={ n } type="button" role="radio" aria-checked={ stars === n } aria-label={ `${n} 星` }
            className={ n <= stars ? 'on' : '' } onClick={() => pickStars( n )}>
            ★
          </button>
        ))}
      </div>

      { stars > 0 && (
        <>
          <p className="small" style={{ marginBottom: 6 }}>
            { isGood( stars ) ? '哪些地方做得好？（可複選）' : '哪裡可以更好？（可複選）' }
          </p>
          <div className="chips" style={{ marginBottom: 8 }}>
            { group.map(( t ) => (
              <button key={ t } type="button" className={ tags.includes( t ) ? 'chip selected' : 'chip' }
                aria-pressed={ tags.includes( t )} onClick={() => toggle( t )}>
                { t }
              </button>
            ))}
          </div>
        </>
      )}

      <div className="field">
        <label htmlFor="review-text">想多說一點 <span className="muted small">（選填）</span></label>
        <textarea id="review-text" className="input" rows={ 2 } maxLength={ REVIEW_TEXT_MAX } value={ text }
          onChange={( e ) => setText( e.target.value )} />
        <p className="muted small" style={{ margin: '4px 0 0' }}>{ text.length }/{ REVIEW_TEXT_MAX }</p>
      </div>

      <div className="field">
        <PhotoPicker max={ REVIEW_PHOTO_MAX } onChange={ onPhotos } />
        <p className="muted small" style={{ margin: '4px 0 0' }}>選填，最多 { REVIEW_PHOTO_MAX } 張，只有您看得到。</p>
      </div>

      <div className="field">
        <label htmlFor="review-private">只給平台看的話 <span className="muted small">（選填，師傅看不到）</span></label>
        <textarea id="review-private" className="input" rows={ 2 } maxLength={ REVIEW_TEXT_MAX } value={ priv }
          onChange={( e ) => setPriv( e.target.value )} />
        <p className="muted small" style={{ margin: '4px 0 0' }}>{ priv.length }/{ REVIEW_TEXT_MAX }</p>
      </div>

      { msg && <p className="err small">{ msg }</p> }
      <div className="pick-row">
        <button type="button" className="btn" onClick={() => setOpen( false )}>先不填</button>
        <button type="button" className="btn primary" disabled={ stars === 0 || uploading }
          onClick={() => setConfirming( true )}>
          { uploading ? '照片上傳中…' : stars === 0 ? '請先選星數' : '送出評價' }
        </button>
      </div>
    </section>
  );
}

// 已送出的評價（只有自己看得到）
export function ReviewDone({ state, justSent }: { state: FeedbackState; justSent: boolean }) {
  const r = state.my_review;
  if ( !r ) {
    return null;
  }
  return (
    <section className="card review-card">
      { justSent && <p className="notice ok" style={{ marginTop: 0 }}>謝謝您的評價！</p> }
      <p className="small" style={{ margin: 0 }}>
        您的評價：<span className="review-stars-text">{ starText( r.stars )}</span>
        { r.tags.length > 0 && <>　{ r.tags.join( '、' )}</> }
      </p>
      <p className="muted small" style={{ margin: '4px 0 0' }}>
        送出後無法修改；之後發現問題，請在這頁按「回報問題」（完工後 14 天內）。
      </p>
    </section>
  );
}
