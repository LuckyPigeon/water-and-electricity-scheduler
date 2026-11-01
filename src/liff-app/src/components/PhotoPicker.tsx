// 照片選取與上傳（評價 C-12、回報問題 C-13）：只收照片、不收影片
// 選好就上傳到 order-media（路徑 {使用者 id}/{檔名}，只有上傳者與平台看得到），父元件拿到的是 Storage 路徑
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { buildPath, kindOf, prepare, removeFromStorage, upload } from '../lib/media';

interface Item {
  id: string;
  preview: string; // 本機 object URL
  path?: string; // 上傳完成後的 Storage 路徑
  progress: number;
  error?: string;
}

export default function PhotoPicker({ max, onChange, label = '附照片' }: {
  max: number; // 這裡最多能再加幾張（回報問題時要扣掉引用的評價照片）
  onChange: ( paths: string[], uploading: boolean ) => void;
  label?: string;
}) {
  const { me } = useAuth();
  const [ items, setItems ] = useState<Item[]>([]);
  const [ notice, setNotice ] = useState<string>();
  const urls = useRef<string[]>([]);

  useEffect(() => () => urls.current.forEach(( u ) => URL.revokeObjectURL( u )), []);
  useEffect(() => {
    onChange( items.filter(( i ) => i.path ).map(( i ) => i.path! ), items.some(( i ) => !i.path && !i.error ));
  }, [ items, onChange ]);

  const patch = ( id: string, p: Partial<Item> ) =>
    setItems(( xs ) => xs.map(( x ) => ( x.id === id ? { ...x, ...p } : x )));

  async function start( id: string, file: File ) {
    try {
      const { blob, type, ext } = await prepare( file, 'image' );
      const path = buildPath( me.id, ext );
      await upload( path, blob, type, ( r ) => patch( id, { progress: r })).promise;
      patch( id, { path, error: undefined });
    } catch ( e ) {
      patch( id, { error: e instanceof Error ? e.message : String( e )});
    }
  }

  function onPick( e: ChangeEvent<HTMLInputElement> ) {
    const files = Array.from( e.target.files ?? []);
    e.target.value = '';
    setNotice( undefined );
    const room = max - items.length;
    const images = files.filter(( f ) => kindOf( f ) === 'image' );
    if ( images.length < files.length ) {
      setNotice( '只能附照片，影片已略過' );
    }
    if ( images.length > room ) {
      setNotice( `照片最多 ${max} 張，多的已略過` );
    }
    const added = images.slice( 0, Math.max( 0, room )).map(( file ) => {
      const preview = URL.createObjectURL( file );
      urls.current.push( preview );
      return { file, item: { id: `${Date.now()}-${Math.random()}`, preview, progress: 0 } as Item };
    });
    setItems(( xs ) => [ ...xs, ...added.map(( a ) => a.item )]);
    added.forEach(( a ) => start( a.item.id, a.file ));
  }

  function remove( it: Item ) {
    setItems(( xs ) => xs.filter(( x ) => x.id !== it.id ));
    if ( it.path ) {
      removeFromStorage([ it.path ]).catch(() => {
        /* 刪不掉只是留一個沒用到的檔案 */
      });
    }
  }

  const full = items.length >= max;
  return (
    <div>
      <label className={ `btn ${full ? 'disabled' : ''}` } style={{ display: 'inline-block' }}>
        📷 { label }（{ items.length }/{ max }）
        <input type="file" accept="image/*" multiple hidden onChange={ onPick } disabled={ full } />
      </label>
      { notice && <p className="notice small">{ notice }</p> }
      { items.length > 0 && (
        <div className="media-grid">
          { items.map(( it ) => (
            <div key={ it.id } className="tile">
              <img className="thumb" src={ it.preview } alt="" />
              { it.error ? (
                <div className="tile-overlay error"><span>{ it.error }</span></div>
              ) : !it.path && (
                <div className="tile-overlay">
                  <span>{ it.progress > 0 ? `${Math.round( it.progress * 100 )}%` : '處理中…' }</span>
                </div>
              )}
              <button type="button" className="tile-remove" aria-label="刪除" onClick={() => remove( it )}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
