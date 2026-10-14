// 下單步驟 2：照片／影片上傳（C-03）
// 選檔後立刻上傳（LINE 在 iOS 選完相簿有時會重新載入頁面，先傳上去比較不會掉檔）。
// 上傳完成的檔案存進草稿 draft.media，建立訂單時寫入 orders.media_paths。
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import StepHeader from '../../components/StepHeader';
import {
  buildPath,
  formatSize,
  kindOf,
  MAX_BYTES,
  MAX_IMAGES,
  MAX_VIDEOS,
  prepare,
  removeFromStorage,
  signedUrls,
  upload,
  type MediaKind,
} from '../../lib/media';
import { useDraft, type DraftMedia } from '../../order/draft';

interface Pending {
  id: string;
  file: File;
  kind: MediaKind;
  preview: string; // 本機 object URL
  progress: number; // 0～1
  error?: string;
  abort?: () => void;
}

export default function StepMedia() {
  const navigate = useNavigate();
  const { me } = useAuth();
  const { draft, update } = useDraft();
  const [ pending, setPending ] = useState<Pending[]>([]);
  const [ notices, setNotices ] = useState<string[]>([]);
  const [ previews, setPreviews ] = useState<Record<string, string>>({}); // path → 顯示用網址
  const localUrls = useRef<string[]>([]);

  const media = draft.media;
  const count = ( k: MediaKind ) =>
    media.filter(( m ) => m.kind === k ).length + pending.filter(( p ) => p.kind === k ).length;
  const uploading = pending.some(( p ) => !p.error );

  // 重新整理後沒有本機預覽 → 向 Storage 要簽名網址（每個檔案只要一次）
  const requested = useRef( new Set<string>());
  useEffect(() => {
    const missing = media.map(( m ) => m.path ).filter(( p ) => !previews[ p ] && !requested.current.has( p ));
    if ( missing.length === 0 ) {
      return;
    }
    missing.forEach(( p ) => requested.current.add( p ));
    signedUrls( missing )
      .then(( urls ) => setPreviews(( prev ) => ({ ...urls, ...prev })))
      .catch(() => {
        /* 縮圖載不出來只顯示圖示，不影響下單 */
      });
  }, [ media, previews ]);

  // 離開頁面時釋放本機預覽
  useEffect(() => () => localUrls.current.forEach(( u ) => URL.revokeObjectURL( u )), []);

  function patchPending( id: string, patch: Partial<Pending> ) {
    setPending(( list ) => list.map(( p ) => ( p.id === id ? { ...p, ...patch } : p )));
  }

  async function start( item: Pending ) {
    try {
      const { blob, type, ext } = await prepare( item.file, item.kind );
      if ( blob.size > MAX_BYTES ) {
        throw new Error( `超過 50MB（${formatSize( blob.size )}），請剪短後再上傳` );
      }
      const path = buildPath( me.id, ext );
      const task = upload( path, blob, type, ( r ) => patchPending( item.id, { progress: r }));
      patchPending( item.id, { abort: task.abort, error: undefined, progress: 0 });
      await task.promise;

      const done: DraftMedia = { path, kind: item.kind, size: blob.size, name: item.file.name };
      update(( d ) => ({ media: [ ...d.media, done ]}));
      setPreviews(( prev ) => ({ ...prev, [ path ]: item.preview }));
      setPending(( list ) => list.filter(( p ) => p.id !== item.id ));
    } catch ( e ) {
      patchPending( item.id, { error: e instanceof Error ? e.message : String( e ), abort: undefined });
    }
  }

  function onPick( e: ChangeEvent<HTMLInputElement> ) {
    const files = Array.from( e.target.files ?? []);
    e.target.value = ''; // 讓同一個檔案可以再選一次
    const msgs: string[] = [];
    let images = count( 'image' );
    let videos = count( 'video' );
    const added: Pending[] = [];

    for ( const file of files ) {
      const kind = kindOf( file );
      if ( !kind ) {
        msgs.push( `「${file.name}」不是照片或影片` );
        continue;
      }
      // 影片在前端先擋；照片會先壓縮，壓完通常遠小於 50MB
      if ( kind === 'video' && file.size > MAX_BYTES ) {
        msgs.push( `影片「${file.name}」${formatSize( file.size )}，超過 50MB 上限。請剪短（建議 30 秒內）或改拍照片` );
        continue;
      }
      if ( kind === 'image' && images >= MAX_IMAGES ) {
        msgs.push( `照片最多 ${MAX_IMAGES} 張，多的已略過` );
        continue;
      }
      if ( kind === 'video' && videos >= MAX_VIDEOS ) {
        msgs.push( `影片最多 ${MAX_VIDEOS} 支，多的已略過` );
        continue;
      }
      if ( kind === 'image' ) {
        images++;
      } else {
        videos++;
      }

      const preview = URL.createObjectURL( file );
      localUrls.current.push( preview );
      added.push({ id: `${Date.now()}-${Math.random()}`, file, kind, preview, progress: 0 });
    }

    setNotices([ ...new Set( msgs )]);
    if ( added.length === 0 ) {
      return;
    }
    setPending(( list ) => [ ...list, ...added ]);
    added.forEach( start );
  }

  function removeDone( m: DraftMedia ) {
    update(( d ) => ({ media: d.media.filter(( x ) => x.path !== m.path )}));
    removeFromStorage([ m.path ]).catch(() => {
      /* 刪不掉只是留一個沒用到的檔案，不影響下單 */
    });
  }

  function removePending( p: Pending ) {
    p.abort?.();
    setPending(( list ) => list.filter(( x ) => x.id !== p.id ));
  }

  // 步驟 1 沒完成就回去（例如直接開這頁的網址）
  if ( !draft.geo || !draft.district ) {
    return <Navigate to="/order/new" replace />;
  }

  return (
    <div className="page with-footer">
      <StepHeader step={ 1 } />

      <p className="small">
        拍下問題位置，師傅不用到場就能先評估。建議拍：
        <br />① 問題處特寫　② 整體環境（看得出在哪裡）　③ 設備型號標籤
      </p>

      <div className="pick-row">
        <label className={ `btn ${count( 'image' ) >= MAX_IMAGES ? 'disabled' : ''}` }>
          📷 照片（{ count( 'image' )}/{ MAX_IMAGES }）
          <input type="file" accept="image/*" multiple hidden onChange={ onPick } disabled={ count( 'image' ) >= MAX_IMAGES } />
        </label>
        <label className={ `btn ${count( 'video' ) >= MAX_VIDEOS ? 'disabled' : ''}` }>
          🎥 影片（{ count( 'video' )}/{ MAX_VIDEOS }）
          <input type="file" accept="video/*" hidden onChange={ onPick } disabled={ count( 'video' ) >= MAX_VIDEOS } />
        </label>
      </div>
      <p className="muted small">可拍攝或從相簿選擇；影片建議 30 秒內，單檔上限 50MB。</p>

      { notices.length > 0 && (
        <div className="notice" role="alert">
          { notices.map(( n ) => (
            <div key={ n }>{ n }</div>
          ))}
        </div>
      )}

      <div className="media-grid">
        { media.map(( m ) => (
          <div key={ m.path } className="tile">
            <Thumb kind={ m.kind } src={ previews[ m.path ]} />
            <span className="tile-size">{ formatSize( m.size )}</span>
            <button type="button" className="tile-remove" aria-label="刪除" onClick={() => removeDone( m )}>
              ✕
            </button>
          </div>
        ))}
        { pending.map(( p ) => (
          <div key={ p.id } className="tile">
            <Thumb kind={ p.kind } src={ p.preview } />
            { p.error ? (
              <div className="tile-overlay error">
                <span>{ p.error }</span>
                <button type="button" className="btn small-btn" onClick={() => start( p )}>
                  重試
                </button>
              </div>
            ) : (
              <div className="tile-overlay">
                <span>{ p.progress > 0 ? `${Math.round( p.progress * 100 )}%` : '處理中…' }</span>
                <div className="bar">
                  <span style={{ width: `${Math.round( p.progress * 100 )}%` }} />
                </div>
              </div>
            )}
            <button type="button" className="tile-remove" aria-label="取消" onClick={() => removePending( p )}>
              ✕
            </button>
          </div>
        ))}
      </div>

      <p className="muted small">照片只用於這次服務與日後證明，平台不會公開或另作他用。</p>

      <footer className="footer-bar">
        <button
          type="button"
          className="btn primary block"
          disabled={ uploading || media.length === 0 }
          onClick={() => navigate( '/order/new/slot' )}
        >
          { uploading ? '上傳中，請稍候…' : media.length === 0 ? '請至少上傳 1 張照片或影片' : '下一步：選擇時段' }
        </button>
      </footer>
    </div>
  );
}

function Thumb({ kind, src }: { kind: MediaKind; src?: string }) {
  if ( !src ) {
    return <div className="thumb placeholder">{ kind === 'video' ? '🎥' : '📷' }</div>;
  }
  if ( kind === 'image' ) {
    return <img className="thumb" src={ src } alt="" />;
  }
  return (
    <>
      { /* #t=0.1 讓 iOS 顯示第一格畫面當縮圖 */ }
      <video className="thumb" src={ `${src}#t=0.1` } preload="metadata" muted playsInline />
      <span className="tile-play">▶</span>
    </>
  );
}
