// 下單步驟 2：照片／影片上傳（C-03）— 下一個做
import StepHeader from '../../components/StepHeader';
import { useDraft } from '../../order/draft';

export default function StepMedia() {
  const { draft } = useDraft();
  return (
    <div className="page">
      <StepHeader step={1} />
      <p className="muted">照片／影片上傳施工中。</p>
      <pre className="debug">{JSON.stringify(draft, null, 2)}</pre>
    </div>
  );
}
