// Khung dùng chung cho các trang công khai như trang chủ, chuyên khoa và liên hệ.
// Khung gồm đầu trang, nội dung trang hiện tại và chân trang.

import { Outlet } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import ChatboxWidget from '@/modules/chat-ai/components/ChatboxWidget';

export default function PublicLayout() {
  return (
    <div className="d-flex flex-column min-vh-100">
      <Header />
      <main className="flex-grow-1">
        <Outlet />
      </main>
      <Footer />
      {/* Chatbox phục vụ khách vãng lai/bệnh nhân trên các trang công khai. */}
      <ChatboxWidget />
    </div>
  );
}
