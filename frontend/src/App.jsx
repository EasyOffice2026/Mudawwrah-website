import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AdminOnly from './admin/AdminOnly.jsx';
import StaffOnly from './admin/StaffOnly.jsx';
import Menu from './customer/Menu.jsx';
import RootRoute, { RootAdminRoute, RootTenantPath } from './platform/RootRoute.jsx';

// The admin panel (and its charting library) is loaded on demand, so a
// customer opening the menu on mobile data never downloads it.
const AdminLayout = lazy(() => import('./admin/AdminLayout.jsx'));
const Banners = lazy(() => import('./admin/pages/Banners.jsx'));
const Dashboard = lazy(() => import('./admin/pages/Dashboard.jsx'));
const Feedback = lazy(() => import('./admin/pages/Feedback.jsx'));
const Inbox = lazy(() => import('./admin/pages/Inbox.jsx'));
const Login = lazy(() => import('./admin/pages/Login.jsx'));
const LegalPage = lazy(() => import('./customer/LegalPage.jsx'));
const MediaLibrary = lazy(() => import('./admin/pages/MediaLibrary.jsx'));
const MenuManager = lazy(() => import('./admin/pages/MenuManager.jsx'));
const Orders = lazy(() => import('./admin/pages/Orders.jsx'));
const Promotions = lazy(() => import('./admin/pages/Promotions.jsx'));
const Reports = lazy(() => import('./admin/pages/Reports.jsx'));
const Settings = lazy(() => import('./admin/pages/Settings.jsx'));
const SoldOut = lazy(() => import('./admin/pages/SoldOut.jsx'));
const Users = lazy(() => import('./admin/pages/Users.jsx'));
const Zones = lazy(() => import('./admin/pages/Zones.jsx'));
// Operator-only, so it stays out of the bundle a customer downloads.
// Automatic printing: the page a branch computer keeps open next to its printer, and the owner's setup page.
const PrintStation = lazy(() => import('./printing/PrintStation.jsx'));
const Printing = lazy(() => import('./admin/pages/Printing.jsx'));
const Closing = lazy(() => import('./admin/pages/Closing.jsx'));
const DailyReport = lazy(() => import('./admin/pages/DailyReport.jsx'));
// A driver's own page (their phone, or the Android app showing it) and a customer's live tracking page.
const DriverPage = lazy(() => import('./driver/DriverPage.jsx'));
const TrackOrder = lazy(() => import('./customer/TrackOrder.jsx'));
const PlatformConsole = lazy(() => import('./platform/PlatformConsole.jsx'));
const PlatformLogin = lazy(() => import('./platform/PlatformLogin.jsx'));

export default function App() {
  return (
    <Suspense fallback={<p className="p-8 text-center text-sm text-gray-500">Loading…</p>}>
    <Routes>
      {/* Platform level on the platform's own host — every restaurant running
          on the same codebase. On a restaurant's own domain these same paths
          resolve to that restaurant instead; see RootRoute. */}
      <Route path="/" element={<RootRoute />} />
      <Route path="/admin/*" element={<RootAdminRoute />} />
      <Route path="/driver/*" element={<RootTenantPath prefix="driver" />} />
      <Route path="/track/*" element={<RootTenantPath prefix="track" />} />
      <Route path="/platform/login" element={<PlatformLogin />} />
      <Route path="/platform" element={<PlatformConsole />} />

      {/* One restaurant. In production this is also reachable at
          <slug>.yourplatform.com or the restaurant's own domain. */}
      <Route path="/r/:slug" element={<Menu />} />
      {/* The restaurant's own About Us / Terms / Refund text; see customer/legal. */}
      <Route path="/r/:slug/about" element={<LegalPage page="about" />} />
      <Route path="/r/:slug/terms" element={<LegalPage page="terms" />} />
      <Route path="/r/:slug/refund-policy" element={<LegalPage page="refund" />} />
      <Route path="/r/:slug/print/:branchId" element={<PrintStation />} />
      <Route path="/r/:slug/driver" element={<DriverPage />} />
      <Route path="/r/:slug/track/:id" element={<TrackOrder />} />
      <Route path="/r/:slug/admin/login" element={<Login />} />
      <Route path="/r/:slug/admin" element={<AdminLayout />}>
        {/* The order desk: the only pages a branch account can open. */}
        <Route path="orders" element={<Orders />} />
        <Route path="sold-out" element={<SoldOut />} />
        {/* Branch managers close their own branch's day with it, so it belongs to the order desk too. */}
        <Route path="closing" element={<Closing />} />
        {/* Each branch sets up its own printer: a branch account sees its own station only (the server decides). */}
        <Route path="printing" element={<Printing />} />
        <Route element={<StaffOnly />}>
          <Route index element={<Dashboard />} />
          <Route path="menu" element={<MenuManager />} />
          <Route path="media" element={<MediaLibrary />} />
          <Route path="banners" element={<Banners />} />
          <Route path="promotions" element={<Promotions />} />
          <Route path="reports" element={<Reports />} />
          <Route path="feedback" element={<Feedback />} />
          <Route path="inbox" element={<Inbox />} />
          {/* The WhatsApp bot's orders on a page of their own: the order list fixed to WhatsApp (own key, own filters). */}
          <Route path="whatsapp-orders" element={<Orders key="whatsapp" channel="WHATSAPP" />} />
          <Route
            path="users"
            element={
              <AdminOnly>
                <Users />
              </AdminOnly>
            }
          />
          {/* The owner's daily report: the owner only (the server refuses everyone else too). */}
          <Route
            path="daily-report"
            element={
              <AdminOnly>
                <DailyReport />
              </AdminOnly>
            }
          />
          <Route
            path="zones"
            element={
              <AdminOnly>
                <Zones />
              </AdminOnly>
            }
          />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}
