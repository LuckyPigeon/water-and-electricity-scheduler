import { Outlet } from 'react-router';
import { OrderDraftProvider } from '../../order/draft';

// /order/new/* 共用同一份草稿
export default function OrderLayout() {
  return (
    <OrderDraftProvider>
      <Outlet />
    </OrderDraftProvider>
  );
}
