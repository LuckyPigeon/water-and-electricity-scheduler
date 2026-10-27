// 下單步驟 1：分類、下單引導選擇題、行情價、問題描述、行政區、地址＋定位、房屋資訊（C-01、C-02）
import { useState } from 'react';
import { useNavigate } from 'react-router';
import Chips from '../../components/Chips';
import StepHeader from '../../components/StepHeader';
import { geocodeAddress, getCurrentPosition, reverseGeocode } from '../../lib/geocode';
import { hasBigJobHint, KEYWORD_HINT } from '../../lib/hints';
import { answersFor, questionsFor } from '../../lib/intake';
import { priceLines } from '../../lib/price';
import { useCategories, useServiceAreas } from '../../lib/refData';
import { useDraft, type Building, type DraftGeo, type HouseAge } from '../../order/draft';

const CITY = '台中市';
const BUILDINGS = [ '公寓', '電梯大樓', '透天', '鐵皮屋' ] as const;
const AGES = [ '10年內', '10～30年', '30年以上', '不確定' ] as const;
const toOptions = <T extends string>( xs: readonly T[]) => xs.map(( x ) => ({ value: x, label: x }));

type Errors = Partial<Record<'category' | 'intake' | 'district' | 'address' | 'building' | 'elevator' | 'floor', string>>;

export default function StepInfo() {
  const navigate = useNavigate();
  const { draft, update } = useDraft();
  const categories = useCategories();
  const areas = useServiceAreas();
  const [ errors, setErrors ] = useState<Errors>({});
  const [ locating, setLocating ] = useState( false );
  const [ geoError, setGeoError ] = useState<string>(); // 輸入的地址查不到
  const [ gpsError, setGpsError ] = useState<string>(); // 「使用目前位置」失敗
  const [ submitting, setSubmitting ] = useState( false );

  const { property } = draft;
  const activeDistricts = areas.data?.map(( a ) => a.district ) ?? [];

  // ---------- 地址 ----------
  function changeAddress( address: string ) {
    const g = draft.geo;
    // GPS 帶入後只是在後面補「5樓」之類，座標照用；其他修改都要重新定位
    const keepGps = g?.source === 'gps' && address.startsWith( g.address );
    update({ address, geo: keepGps ? g : undefined });
    setGeoError( undefined );
  }

  function changeDistrict( district: string | undefined ) {
    update({ district, geo: draft.geo?.district === district ? draft.geo : undefined });
    setErrors(( e ) => ({ ...e, district: undefined }));
  }

  async function useMyLocation() {
    setLocating( true );
    setGpsError( undefined );
    try {
      const pos = await getCurrentPosition();
      const r = await reverseGeocode( pos.lat, pos.lng );
      if ( r.city !== CITY || !activeDistricts.includes( r.district )) {
        throw new Error( `目前位置在${r.city}${r.district}，不在服務範圍內` );
      }
      const geo: DraftGeo = {
        lat: pos.lat, // 用手機 GPS 的座標，比反查結果準
        lng: pos.lng,
        formatted: r.formatted_address,
        placeId: r.place_id,
        precise: true,
        source: 'gps',
        address: r.street,
        district: r.district,
      };
      update({ district: r.district, address: r.street, geo });
      setErrors(( e ) => ({ ...e, district: undefined, address: undefined }));
    } catch ( e ) {
      setGpsError( e instanceof Error ? e.message : String( e ));
    } finally {
      setLocating( false );
    }
  }

  // ---------- 房屋資訊 ----------
  function changeBuilding( building: Building | undefined ) {
    // 電梯大樓預設有電梯、透天預設沒有；案主仍可改
    let elevator = property.elevator;
    if ( elevator === undefined && building === '電梯大樓' ) {
      elevator = true;
    }
    if ( elevator === undefined && building === '透天' ) {
      elevator = false;
    }
    update({ property: { ...property, building, elevator }});
    setErrors(( e ) => ({ ...e, building: undefined, elevator: undefined }));
  }

  // ---------- 下一步 ----------
  async function next() {
    const errs: Errors = {};
    if ( !draft.category ) {
      errs.category = '請選擇修繕項目';
    }
    if ( questionsFor( draft.category ).some(( q ) => !draft.intake?.[ q.id ])) {
      errs.intake = '請回答上面的問題（不確定可以選「不確定」）';
    }
    if ( !draft.district ) {
      errs.district = '請選擇行政區';
    }
    if ( !draft.address.trim()) {
      errs.address = '請輸入地址';
    }
    if ( !property.building ) {
      errs.building = '請選擇建物類型';
    }
    if ( property.elevator === undefined ) {
      errs.elevator = '請選擇有無電梯';
    }
    const floor = property.floor;
    if ( floor === undefined || !Number.isInteger( floor ) || floor === 0 || floor < -5 || floor > 99 ) {
      errs.floor = '請輸入施工位置樓層（地下室填 -1）';
    }
    setErrors( errs );
    if ( Object.keys( errs ).length > 0 ) {
      document.querySelector( '.field-error' )?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if ( !draft.geo ) {
      setSubmitting( true );
      setGeoError( undefined );
      try {
        const address = draft.address.trim();
        const r = await geocodeAddress( `${CITY}${draft.district}${address}` );
        if ( r.city !== CITY || r.district !== draft.district ) {
          throw new Error( `這個地址在${r.city}${r.district}，請確認行政區與地址是否正確` );
        }
        update({
          geo: {
            lat: r.lat,
            lng: r.lng,
            formatted: r.formatted_address,
            placeId: r.place_id,
            precise: r.precise,
            source: 'address',
            address,
            district: r.district,
          },
        });
        // 只對到路段：停在這頁讓案主看提示，再按一次才前進
        if ( !r.precise ) {
          return;
        }
      } catch ( e ) {
        setGeoError( e instanceof Error ? e.message : String( e ));
        return;
      } finally {
        setSubmitting( false );
      }
    }
    navigate( '/order/new/media' );
  }

  const loadError = categories.error ?? areas.error;
  if ( loadError ) {
    return <div className="page"><p className="err">{ loadError }</p></div>;
  }
  if ( !categories.data || !areas.data ) {
    return <div className="center muted">載入中…</div>;
  }

  return (
    <div className="page with-footer">
      <StepHeader step={ 0 } />

      <section className="field">
        <label>修繕項目</label>
        <Chips
          columns={ 2 }
          options={ categories.data.map(( c ) => ({ value: c.code, label: c.name }))}
          value={ draft.category }
          onChange={( category ) => {
            update(( d ) => ({ category, intake: answersFor( category, d.intake )}));
            setErrors(( e ) => ({ ...e, category: undefined, intake: undefined }));
          }}
        />
        { errors.category && <p className="field-error">{ errors.category }</p> }
        { /* 下單引導：差異大的分類最多一兩題，必答 */ }
        { questionsFor( draft.category ).map(( q ) => (
          <div key={ q.id } className="intake-q">
            <p className="small" style={{ margin: '8px 0 4px' }}>{ q.label }</p>
            <Chips
              columns={ 2 }
              options={ toOptions( q.options )}
              value={ draft.intake?.[ q.id ]}
              onChange={( a ) => {
                update(( d ) => ({ intake: { ...answersFor( d.category, d.intake ), ...( a ? {[ q.id ]: a } : {})}}));
                setErrors(( e ) => ({ ...e, intake: undefined }));
              }}
            />
          </div>
        ))}
        { errors.intake && <p className="field-error">{ errors.intake }</p> }
        { priceLines( categories.data.find(( c ) => c.code === draft.category ), draft.intake )?.map(( t ) => (
          <p key={ t } className="info-box small" style={{ margin: '8px 0 0' }}>{ t }</p>
        ))}
        <textarea
          className="input"
          rows={ 2 }
          maxLength={ 200 }
          placeholder="簡單描述問題（選填），例：廚房水龍頭關不緊一直滴水"
          value={ draft.description ?? '' }
          onChange={( e ) => {
            const description = e.target.value;
            // 曾跳出關鍵字提示：送出訂單時寫一筆提示紀錄（hint_events）
            update(( d ) => ({ description, keywordHintShown: d.keywordHintShown || hasBigJobHint( description )}));
          }}
        />
        <p className="muted small" style={{ margin: 0 }}>
          有其他想一起處理的問題，請一起寫在這裡，師傅接單時會一起估施工時間與材料。
        </p>
        { hasBigJobHint( draft.description ) && <p className="notice small">{ KEYWORD_HINT }</p> }
      </section>

      <section className="field">
        <label>地址</label>
        <button type="button" className="btn block" onClick={ useMyLocation } disabled={ locating }>
          { locating ? '定位中…' : '📍 使用目前位置（人在現場時）' }
        </button>
        { /* 定位錯誤緊接在按鈕下方，按了沒反應時才看得到原因 */ }
        { gpsError && <p className="field-error">{ gpsError }</p> }
        <p className="muted small">或手動選擇行政區並輸入地址（目前服務台中市以下行政區）</p>
        <Chips
          columns={ 4 }
          options={ toOptions( activeDistricts )}
          value={ draft.district }
          onChange={ changeDistrict }
        />
        { errors.district && <p className="field-error">{ errors.district }</p> }
        <div className="address-row">
          <span className="prefix">{ CITY }{ draft.district ?? '' }</span>
          <input
            className="input"
            placeholder="例：台灣大道三段99號5樓"
            value={ draft.address }
            autoComplete="street-address"
            onChange={( e ) => {
              changeAddress( e.target.value );
              setErrors(( er ) => ({ ...er, address: undefined }));
            }}
          />
        </div>
        { errors.address && <p className="field-error">{ errors.address }</p> }
        { geoError && <p className="field-error">{ geoError }</p> }
        { draft.geo && (
          <p className={ draft.geo.precise ? 'geo-ok' : 'geo-warn' }>
            { draft.geo.precise ? '✓ 已定位：' : '⚠ 只對到附近位置：' }
            { draft.geo.formatted }
            { !draft.geo.precise && (
              <>
                <br />
                請確認門牌號碼是否正確；確認無誤可直接按「下一步」
              </>
            )}
          </p>
        )}
      </section>

      <section className="field">
        <label>建物類型</label>
        <Chips
          columns={ 4 }
          options={ toOptions( BUILDINGS )}
          value={ property.building }
          onChange={ changeBuilding }
        />
        { errors.building && <p className="field-error">{ errors.building }</p> }
      </section>

      <section className="field two-col">
        <div>
          <label>電梯</label>
          <Chips
            columns={ 2 }
            options={[{ value: 'yes', label: '有' }, { value: 'no', label: '無' }]}
            value={ property.elevator === undefined ? undefined : property.elevator ? 'yes' : 'no' }
            onChange={( v ) => {
              update({ property: { ...property, elevator: v === undefined ? undefined : v === 'yes' }});
              setErrors(( e ) => ({ ...e, elevator: undefined }));
            }}
          />
          { errors.elevator && <p className="field-error">{ errors.elevator }</p> }
        </div>
        <div>
          <label htmlFor="floor">施工位置樓層</label>
          <div className="floor-input">
            <input
              id="floor"
              className="input"
              type="number"
              inputMode="numeric"
              min={ -5 }
              max={ 99 }
              placeholder="例：5"
              value={ property.floor ?? '' }
              onChange={( e ) => {
                const v = e.target.value === '' ? undefined : Number( e.target.value );
                update({ property: { ...property, floor: v }});
                setErrors(( er ) => ({ ...er, floor: undefined }));
              }}
            />
            <span>樓</span>
          </div>
          { errors.floor && <p className="field-error">{ errors.floor }</p> }
        </div>
      </section>

      <section className="field">
        <label>屋齡 <span className="muted small">（選填）</span></label>
        <Chips<HouseAge>
          columns={ 4 }
          allowClear
          options={ toOptions( AGES )}
          value={ property.age }
          onChange={( age ) => update({ property: { ...property, age }})}
        />
      </section>

      <footer className="footer-bar">
        <button type="button" className="btn primary block" onClick={ next } disabled={ submitting || locating }>
          { submitting ? '確認地址中…' : '下一步：上傳照片' }
        </button>
      </footer>
    </div>
  );
}
