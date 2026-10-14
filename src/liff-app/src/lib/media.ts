// 照片／影片上傳到 Supabase Storage（order-media bucket，私有）
// - 照片：先在手機上縮成最長邊 1920px 的 JPEG，再上傳（一張約幾百 KB）
// - 影片：原檔上傳，不轉檔
// - 用 XMLHttpRequest 而不是 supabase-js 的 upload()，因為要顯示上傳進度
import { SUPABASE_KEY, SUPABASE_URL } from '../config';
import { supabase } from './supabase';

export const BUCKET = 'order-media';
export const MAX_BYTES = 50 * 1024 * 1024; // 與 bucket 的 file_size_limit 一致（免費版上限）
export const MAX_IMAGES = 6;
export const MAX_VIDEOS = 2;

// 與 bucket 的 allowed_mime_types 一致
const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4' };

export type MediaKind = 'image' | 'video';

export function kindOf( file: File ): MediaKind | null {
  if ( file.type.startsWith( 'image/' )) {
    return 'image';
  }
  if ( file.type.startsWith( 'video/' )) {
    return 'video';
  }
  const ext = file.name.split( '.' ).pop()?.toLowerCase() ?? '';
  if ([ 'jpg', 'jpeg', 'png', 'heic', 'heif', 'webp' ].includes( ext )) {
    return 'image';
  }
  if ( ext in VIDEO_TYPES ) {
    return 'video';
  }
  return null;
}

export function formatSize( bytes: number ): string {
  if ( bytes < 1024 * 1024 ) {
    return `${Math.max( 1, Math.round( bytes / 1024 ))} KB`;
  }
  return `${( bytes / 1024 / 1024 ).toFixed( 1 )} MB`;
}

function loadImage( url: string ): Promise<HTMLImageElement> {
  return new Promise(( resolve, reject ) => {
    const img = new Image();
    img.onload = () => resolve( img );
    img.onerror = () => reject( new Error( '無法讀取這張照片' ));
    img.src = url;
  });
}

// 縮圖成 JPEG；瀏覽器解不開（例如部分 Android 的 HEIC）就回傳 null，改傳原檔
export async function compressImage( file: File, maxSide = 1920, quality = 0.8 ): Promise<Blob | null> {
  const url = URL.createObjectURL( file );
  try {
    const img = await loadImage( url );
    const scale = Math.min( 1, maxSide / Math.max( img.naturalWidth, img.naturalHeight ));
    const w = Math.round( img.naturalWidth * scale );
    const h = Math.round( img.naturalHeight * scale );
    const canvas = document.createElement( 'canvas' );
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext( '2d' );
    if ( !ctx ) {
      return null;
    }
    ctx.drawImage( img, 0, 0, w, h ); // 現代瀏覽器會自動套用 EXIF 方向
    const blob = await new Promise<Blob | null>(( r ) => canvas.toBlob( r, 'image/jpeg', quality ));
    canvas.width = canvas.height = 0; // iOS 釋放 canvas 記憶體
    // 原本就是小張 JPEG 時，壓完反而變大就用原檔
    if ( blob && file.type === 'image/jpeg' && blob.size >= file.size ) {
      return null;
    }
    return blob;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL( url );
  }
}

// 準備要上傳的內容：回傳 blob、Content-Type、副檔名
export async function prepare( file: File, kind: MediaKind ): Promise<{ blob: Blob; type: string; ext: string }> {
  if ( kind === 'image' ) {
    const jpeg = await compressImage( file );
    if ( jpeg ) {
      return { blob: jpeg, type: 'image/jpeg', ext: 'jpg' };
    }
    const ext = ( file.name.split( '.' ).pop() ?? 'jpg' ).toLowerCase();
    return { blob: file, type: file.type || 'image/jpeg', ext };
  }
  const ext = ( file.name.split( '.' ).pop() ?? 'mp4' ).toLowerCase();
  const type = VIDEO_TYPES[ ext ] ?? file.type;
  if ( !Object.values( VIDEO_TYPES ).includes( type )) {
    throw new Error( '影片格式不支援，請改用手機相機錄製的影片（MP4 / MOV）' );
  }
  return { blob: file, type, ext: ext === 'm4v' ? 'mp4' : ext };
}

export function buildPath( userId: string, ext: string ): string {
  const rand = Math.random().toString( 36 ).slice( 2, 8 );
  return `${userId}/${Date.now()}-${rand}.${ext}`;
}

// 上傳單一檔案，onProgress 回報 0～1；回傳的 abort() 可取消
export function upload(
  path: string,
  blob: Blob,
  contentType: string,
  onProgress: ( ratio: number ) => void,
): { promise: Promise<void>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = ( async () => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if ( !token ) {
      throw new Error( '登入已過期，請重新開啟頁面' );
    }

    await new Promise<void>(( resolve, reject ) => {
      const encoded = path.split( '/' ).map( encodeURIComponent ).join( '/' );
      xhr.open( 'POST', `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encoded}` );
      xhr.setRequestHeader( 'Authorization', `Bearer ${token}` );
      xhr.setRequestHeader( 'apikey', SUPABASE_KEY );
      xhr.setRequestHeader( 'Content-Type', contentType );
      xhr.setRequestHeader( 'x-upsert', 'false' );
      xhr.upload.onprogress = ( e ) => {
        if ( e.lengthComputable ) {
          onProgress( e.loaded / e.total );
        }
      };
      xhr.onload = () => {
        if ( xhr.status >= 200 && xhr.status < 300 ) {
          return resolve();
        }
        let msg = `上傳失敗（${xhr.status}）`;
        if ( xhr.status === 413 ) {
          msg = '檔案超過 50MB';
        } else if ( xhr.status === 415 || /mime/i.test( xhr.responseText )) {
          msg = '檔案格式不支援';
        } else if ( xhr.status === 401 || xhr.status === 403 ) {
          msg = '沒有上傳權限，請重新開啟頁面';
        }
        reject( new Error( msg ));
      };
      xhr.onerror = () => reject( new Error( '網路中斷，請重試' ));
      xhr.onabort = () => reject( new Error( '已取消' ));
      xhr.send( blob );
    });
  })();
  return { promise, abort: () => xhr.abort()};
}

export async function removeFromStorage( paths: string[]) {
  if ( paths.length ) {
    await supabase.storage.from( BUCKET ).remove( paths );
  }
}

// 重新整理後本機預覽會不見，改用短效簽名網址顯示縮圖
export async function signedUrls( paths: string[]): Promise<Record<string, string>> {
  if ( !paths.length ) {
    return {};
  }
  const { data } = await supabase.storage.from( BUCKET ).createSignedUrls( paths, 3600 );
  const out: Record<string, string> = {};
  for ( const d of data ?? []) {
    if ( d.path && d.signedUrl ) {
      out[ d.path ] = d.signedUrl;
    }
  }
  return out;
}
