// 地址 ↔ 座標：呼叫 Edge Function geocode（Google key 只在後端）
// 之後要換 ORS / TGOS 只改 Edge Function，這裡不用動
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';

export interface GeoResult {
  lat: number;
  lng: number;
  formatted_address: string;
  street: string;
  city: string;
  district: string;
  place_id: string;
  precise: boolean; // false = 只對到路段或區域，要請案主確認
}

async function call( body: Record<string, unknown> ): Promise<GeoResult> {
  const { data, error } = await supabase.functions.invoke<GeoResult>( 'geocode', { body });
  if ( !error && data ) {
    return data;
  }

  if ( error instanceof FunctionsHttpError ) {
    const detail = await error.context.json().catch(() => ({}));
    if ( detail.error === 'not_found' ) {
      throw new Error( '找不到這個地址，請確認路名與門牌' );
    }
    if ( detail.detail === 'OVER_QUERY_LIMIT' ) {
      throw new Error( '定位服務今日使用量已滿，請明天再試或聯絡我們' );
    }
  }
  throw new Error( '定位服務暫時無法使用，請稍後再試' );
}

export const geocodeAddress = ( address: string ) => call({ address });
export const reverseGeocode = ( lat: number, lng: number ) => call({ lat, lng });

// 手機 GPS（LINE 內建瀏覽器會跳出位置權限詢問）
export function getCurrentPosition(): Promise<{ lat: number; lng: number }> {
  return new Promise(( resolve, reject ) => {
    if ( !navigator.geolocation ) {
      return reject( new Error( '此裝置不支援定位，請直接輸入地址' ));
    }
    // 自己再加一層時限：瀏覽器的 timeout 不含「等使用者允許權限」的時間，
    // 部分 Android 的 LINE 內建瀏覽器連權限詢問都不會跳，請求會一直卡住、沒有任何回應
    const timer = setTimeout(() => {
      reject( new Error( '定位沒有回應。請確認手機已允許 LINE 使用位置（設定 → 應用程式 → LINE → 權限 → 位置），或直接輸入地址' ));
    }, 20000 );
    navigator.geolocation.getCurrentPosition(
      ( p ) => {
        clearTimeout( timer );
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude });
      },
      ( e ) => {
        clearTimeout( timer );
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? '沒有定位權限。請到手機設定允許 LINE 使用位置，或直接輸入地址'
              : '定位失敗，請到戶外或改為直接輸入地址',
          ),
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
