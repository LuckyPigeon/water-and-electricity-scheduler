import { BrowserRouter, Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthProvider';
import Home from './pages/Home';
import NotFound from './pages/NotFound';
import OrderDone from './pages/OrderDone';
import OrderLayout from './pages/order/OrderLayout';
import StepInfo from './pages/order/StepInfo';
import StepMedia from './pages/order/StepMedia';
import StepSlot from './pages/order/StepSlot';
import StepConfirm from './pages/order/StepConfirm';
import Reschedule from './pages/Reschedule';
import UnableChoice from './pages/UnableChoice';
import MasterHome from './pages/master/MasterHome';
import MasterSettings from './pages/master/MasterSettings';
import PersonalJobs from './pages/master/PersonalJobs';
import OfferPage from './pages/master/OfferPage';
import AdminHome from './pages/admin/AdminHome';
import AdminDispatch from './pages/admin/AdminDispatch';
import AdminRoutes from './pages/admin/AdminRoutes';
import AdminCancels from './pages/admin/AdminCancels';
import RoutePage from './pages/master/RoutePage';
import CancelOrder from './pages/CancelOrder';
import ReportIssue from './pages/ReportIssue';
import MasterRecent from './pages/master/MasterRecent';
import AdminComp from './pages/admin/AdminComp';

// AuthProvider 會先跑 liff.init()；LIFF 處理完 liff.state（深層連結）後才建立 Router，
// 所以 https://liff.line.me/{LIFF_ID}/order/new 會正確進到 /order/new。
export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={ <Home /> } />
          <Route path="/order/new" element={ <OrderLayout /> }>
            <Route index element={ <StepInfo /> } />
            <Route path="media" element={ <StepMedia /> } />
            <Route path="slot" element={ <StepSlot /> } />
            <Route path="confirm" element={ <StepConfirm /> } />
          </Route>
          <Route path="/orders/:id" element={ <OrderDone /> } />
          <Route path="/orders/:id/reschedule" element={ <Reschedule /> } />
          <Route path="/orders/:id/unable/withdraw" element={ <UnableChoice mode="withdraw" /> } />
          <Route path="/orders/:id/unable/rematch" element={ <UnableChoice mode="rematch" /> } />
          <Route path="/orders/:id/cancel" element={ <CancelOrder /> } />
          <Route path="/orders/:id/report" element={ <ReportIssue /> } />
          <Route path="/master" element={ <MasterHome /> } />
          <Route path="/master/settings" element={ <MasterSettings /> } />
          <Route path="/master/jobs" element={ <PersonalJobs /> } />
          <Route path="/master/route" element={ <RoutePage /> } />
          <Route path="/master/recent" element={ <MasterRecent /> } />
          <Route path="/offers/:id" element={ <OfferPage /> } />
          <Route path="/admin" element={ <AdminHome /> } />
          <Route path="/admin/dispatch" element={ <AdminDispatch /> } />
          <Route path="/admin/routes" element={ <AdminRoutes /> } />
          <Route path="/admin/cancels" element={ <AdminCancels /> } />
          <Route path="/admin/comp" element={ <AdminComp /> } />
          <Route path="*" element={ <NotFound /> } />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
