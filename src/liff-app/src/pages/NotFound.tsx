import { Link } from 'react-router';

export default function NotFound() {
  return (
    <div className="page">
      <h2>找不到這個頁面</h2>
      <Link to="/">回首頁</Link>
    </div>
  );
}
