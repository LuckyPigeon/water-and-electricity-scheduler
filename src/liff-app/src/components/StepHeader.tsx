import { useNavigate } from 'react-router';

export const ORDER_STEPS = [ '需求與地址', '照片／影片', '預約時段', '確認送出' ] as const;

export default function StepHeader({ step }: { step: number }) {
  const navigate = useNavigate();
  return (
    <header className="step-header">
      <button type="button" className="back" onClick={() => navigate( -1 )} aria-label="上一頁">‹</button>
      <div>
        <div className="muted small">步驟 { step + 1 }／{ ORDER_STEPS.length }</div>
        <h1>{ ORDER_STEPS[ step ]}</h1>
      </div>
      <div className="progress" aria-hidden>
        { ORDER_STEPS.map(( _, i ) => (
          <span key={ i } className={ i <= step ? 'on' : '' } />
        ))}
      </div>
    </header>
  );
}
