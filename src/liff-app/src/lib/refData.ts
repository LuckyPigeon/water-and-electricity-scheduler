// 設定表（分類、服務區域、時段）：整個 App 只讀一次
import { useEffect, useState } from 'react';
import { supabase } from './supabase';

export interface Category {
  code: string;
  name: string;
  default_duration_min: number;
}
export interface ServiceArea {
  district: string;
}
export interface TimeSlot {
  code: string; // morning / afternoon / evening
  name: string; // 上午
  start_time: string; // '09:00:00'（台北時間）
  end_time: string;
}

function cached<T>( load: () => PromiseLike<T> ) {
  let p: Promise<T> | null = null;
  return () => {
    p ??= Promise.resolve( load()).catch(( e ) => {
      p = null; // 失敗時下次重試
      throw e;
    });
    return p;
  };
}

const loadCategories = cached( async () => {
  const { data, error } = await supabase
    .from( 'category_defaults' )
    .select( 'code, name, default_duration_min' )
    .eq( 'is_active', true )
    .order( 'sort_order' );
  if ( error ) {
    throw new Error( '讀取分類失敗：' + error.message );
  }
  return data as Category[];
});

const loadServiceAreas = cached( async () => {
  const { data, error } = await supabase
    .from( 'service_areas' )
    .select( 'district' )
    .eq( 'is_active', true )
    .order( 'sort_order' );
  if ( error ) {
    throw new Error( '讀取服務區域失敗：' + error.message );
  }
  return data as ServiceArea[];
});

const loadTimeSlots = cached( async () => {
  const { data, error } = await supabase
    .from( 'time_slots' )
    .select( 'code, name, start_time, end_time' )
    .eq( 'is_active', true )
    .order( 'sort_order' );
  if ( error ) {
    throw new Error( '讀取預約時段失敗：' + error.message );
  }
  return data as TimeSlot[];
});

function useLoad<T>( load: () => Promise<T> ) {
  const [ state, setState ] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    load()
      .then(( data ) => setState({ data }))
      .catch(( e: Error ) => setState({ error: e.message }));
  }, [ load ]);
  return state;
}

export const useCategories = () => useLoad( loadCategories );
export const useServiceAreas = () => useLoad( loadServiceAreas );
export const useTimeSlots = () => useLoad( loadTimeSlots );
