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

export interface OrderDraft {
  category?: string;
  description?: string;
  district?: string;
  address: string;
  geo?: DraftGeo;
  property: PropertyInfo;
}

const empty: OrderDraft = { address: '', property: {} };

interface Ctx {
  draft: OrderDraft;
  update: (patch: Partial<OrderDraft>) => void;
  reset: () => void;
}
const DraftContext = createContext<Ctx | null>(null);

function load(key: string): OrderDraft {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return { ...empty, ...JSON.parse(raw) };
  } catch {
    /* 無痕模式或資料壞掉：用空白草稿 */
  }
  return empty;
}

export function OrderDraftProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const key = `order-draft:${me.id}`; // 換帳號不會看到別人的草稿
  const [draft, setDraft] = useState<OrderDraft>(() => load(key));

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(draft));
    } catch {
      /* 存不了就算了，只是少了續填功能 */
    }
  }, [key, draft]);

  const value: Ctx = {
    draft,
    update: (patch) => setDraft((d) => ({ ...d, ...patch })),
    reset: () => setDraft(empty),
  };
  return <DraftContext.Provider value={value}>{children}</DraftContext.Provider>;
}

export function useDraft(): Ctx {
  const ctx = useContext(DraftContext);
  if (!ctx) throw new Error('useDraft 必須在 OrderDraftProvider 裡使用');
  return ctx;
}
