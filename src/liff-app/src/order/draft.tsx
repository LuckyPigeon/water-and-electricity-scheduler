// 下單草稿：四個步驟共用，存在 localStorage，關掉 LINE 再回來還在
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';

export type Building = '公寓' | '電梯大樓' | '透天' | '鐵皮屋';
export type HouseAge = '10年內' | '10～30年' | '30年以上' | '不確定';

export interface PropertyInfo {
  building?: Building;
  elevator?: boolean;
  floor?: number;
  age?: HouseAge;
}

export interface DraftGeo {
  lat: number;
  lng: number;
  formatted: string;
  placeId: string;
  precise: boolean;
  source: 'gps' | 'address';
  address: string; // 取得座標時的地址；地址改了就要重新定位
  district: string;
}

// 已上傳到 Storage（order-media bucket）的檔案；建立訂單時 path 寫進 orders.media_paths
export interface DraftMedia {
  path: string; // {user_id}/{時間}-{亂數}.{副檔名}
  kind: 'image' | 'video';
  size: number; // bytes（上傳後的大小）
  name: string; // 原始檔名，只用來顯示
}

// 案主選的理想時段（保證師傅在時段內抵達）；start/end 寫進 orders.slot_start / slot_end
export interface DraftSlot {
  date: string; // YYYY-MM-DD（台北）
  code: string; // time_slots.code
  name: string; // 上午
  start: string; // 2026-10-10T09:00:00+08:00
  end: string;
}

export interface OrderDraft {
  category?: string;
  description?: string;
  district?: string;
  address: string;
  geo?: DraftGeo;
  property: PropertyInfo;
  media: DraftMedia[];
  slot?: DraftSlot;
  slotNote?: string; // 時段備註（選填，只供師傅參考，不納入排程）
  keywordHintShown?: boolean; // 問題描述曾跳出關鍵字提示（送出時寫提示紀錄）
  contactHintSlotNote?: boolean; // 時段備註曾跳出聯絡方式提示（送出時寫提示紀錄）
  intake?: Record<string, string>; // 下單引導選擇題的答案（orders.intake_answers）
  orderId?: string; // 訂單已建立但預授權還沒成功時記住，重試不會重複建單
}

const empty: OrderDraft = { address: '', property: {}, media: []};

interface Ctx {
  draft: OrderDraft;
  // 可傳物件，或傳函式（依最新草稿計算，多個上傳同時完成時不會互相覆蓋）
  update: ( patch: Partial<OrderDraft> | (( d: OrderDraft ) => Partial<OrderDraft> )) => void;
  reset: () => void;
}
const DraftContext = createContext<Ctx | null>( null );

function load( key: string ): OrderDraft {
  try {
    const raw = localStorage.getItem( key );
    if ( raw ) {
      return { ...empty, ...JSON.parse( raw )};
    }
  } catch {
    /* 無痕模式或資料壞掉：用空白草稿 */
  }
  return empty;
}

export function OrderDraftProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const key = `order-draft:${me.id}`; // 換帳號不會看到別人的草稿
  const [ draft, setDraft ] = useState<OrderDraft>(() => load( key ));

  useEffect(() => {
    try {
      localStorage.setItem( key, JSON.stringify( draft ));
    } catch {
      /* 存不了就算了，只是少了續填功能 */
    }
  }, [ key, draft ]);

  const value: Ctx = {
    draft,
    update: ( patch ) => setDraft(( d ) => ({ ...d, ...( typeof patch === 'function' ? patch( d ) : patch )})),
    reset: () => setDraft( empty ),
  };
  return <DraftContext.Provider value={ value }>{ children }</DraftContext.Provider>;
}

export function useDraft(): Ctx {
  const ctx = useContext( DraftContext );
  if ( !ctx ) {
    throw new Error( 'useDraft 必須在 OrderDraftProvider 裡使用' );
  }
  return ctx;
}
