// 下單引導選擇題（C-01，10/28 定案）：差異大的分類最多一兩題，全部必答、都有「不確定」；單純分類不加題目
// 答案存 orders.intake_answers（{ 題目 id: 答案 }），師傅接單頁、路線頁顯示
export interface IntakeQuestion {
  id: string;
  label: string; // 題目（師傅端顯示用的短標題也用這個）
  options: string[];
}

export const INTAKE_QUESTIONS: Record<string, IntakeQuestion[]> = {
  faucet: [
    {
      id: 'faucet_issue', label: '問題是？',
      options: [ '水龍頭更換或滴水', '看得到的水管漏水', '牆面、天花板或地板滲水', '不確定' ],
    },
  ],
  toilet: [
    { id: 'toilet_issue', label: '問題是？', options: [ '堵塞', '漏水或水箱零件', '整個更換', '不確定' ]},
  ],
  heater: [
    { id: 'heater_job', label: '要更換還是維修？', options: [ '更換新的', '維修（不熱、點不著、漏水）', '不確定' ]},
    { id: 'heater_type', label: '熱水器種類', options: [ '電熱水器', '天然氣', '桶裝瓦斯', '不確定' ]},
  ],
  breaker: [
    { id: 'breaker_scope', label: '跳電範圍', options: [ '單一插座或電器', '某個區域', '整間沒電', '不確定' ]},
    { id: 'breaker_state', label: '狀況', options: [ '偶爾跳、推得回去', '推回去馬上又跳', '推不回去', '不確定' ]},
  ],
};

export type IntakeAnswers = Record<string, string>;

export const questionsFor = ( category?: string ): IntakeQuestion[] =>
  ( category && INTAKE_QUESTIONS[ category ]) || [];

// 只留這個分類的答案（換分類時清掉其他分類的）
export function answersFor( category: string | undefined, answers: IntakeAnswers | undefined ): IntakeAnswers {
  const out: IntakeAnswers = {};
  for ( const q of questionsFor( category )) {
    if ( answers?.[ q.id ]) {
      out[ q.id ] = answers[ q.id ];
    }
  }
  return out;
}

// 師傅端與確認頁顯示：「問題是？堵塞」；舊題目 id 找不到時照原樣顯示
export function intakeLines( answers: IntakeAnswers | null | undefined ): string[] {
  const all = Object.values( INTAKE_QUESTIONS ).flat();
  return Object.entries( answers ?? {}).map(([ id, a ]) => {
    const q = all.find(( x ) => x.id === id );
    return q ? `${q.label.replace( /？$/, '' )}：${a}` : `${id}：${a}`;
  });
}
