import { BrowserRouter, Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthProvider';
import Home from './pages/Home';
import NewOrder from './pages/NewOrder';
import NotFound from './pages/NotFound';

// AuthProvider 會先跑 liff.init()；LIFF 處理完 liff.state（深層連結）後才建立 Router，
// 所以 https://liff.line.me/{LIFF_ID}/order/new 會正確進到 /order/new。
export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/order/new" element={<NewOrder />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
