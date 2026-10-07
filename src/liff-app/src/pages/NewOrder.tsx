import { Link } from 'react-router';

// W2：下單表單（分類、行政區、地址、定位、房屋資訊）→ 照片影片 → 時段 → 預授權確認
export default function NewOrder() {
  return (
    <div className="page">
      <h1>預約水電</h1>
      <p className="muted">下單表單施工中（W2）</p>
      <Link to="/">← 回首頁</Link>
    </div>
  );
}
