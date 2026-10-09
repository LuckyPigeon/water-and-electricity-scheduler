// 下單步驟 4：預授權確認（C-05）— 下一個做
import StepHeader from '../../components/StepHeader';
import { useDraft } from '../../order/draft';

export default function StepConfirm() {
  const { draft } = useDraft();
  return (
    <div className="page">
      <StepHeader step={3} />
      <p className="muted">預授權確認頁施工中。</p>
      <pre className="debug">{JSON.stringify(draft, null, 2)}</pre>
    </div>
  );
}
