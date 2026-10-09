// 下單步驟 3：預約時段（C-04）— 下一個做
import StepHeader from '../../components/StepHeader';
import { useDraft } from '../../order/draft';

export default function StepSlot() {
  const { draft } = useDraft();
  return (
    <div className="page">
      <StepHeader step={2} />
      <p className="muted">預約時段施工中。</p>
      <pre className="debug">{JSON.stringify(draft, null, 2)}</pre>
    </div>
  );
}
