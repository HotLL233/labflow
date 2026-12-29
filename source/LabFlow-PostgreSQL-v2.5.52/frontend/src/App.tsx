import React, { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import { UserProvider, useUser } from './UserContext';
import { UiDisplayProvider } from './UiDisplayContext';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import { FONT } from './constants/designTokens';
import { ManagementProvider } from './components/ManagementContext';
import { TourProvider } from './components/tour/TourProvider';

const HomePage = lazy(() => import('./pages/HomePage'));
const SamplePortal = lazy(() => import('./pages/SamplePortal'));
const WorkloadPortal = lazy(() => import('./pages/WorkloadPortal'));
const AuxiliaryWorkPage = lazy(() => import('./pages/AuxiliaryWorkPage'));
const EntryPage = lazy(() => import('./pages/EntryPage'));
const SampleEntryPage = lazy(() => import('./pages/SampleEntryPage'));
const SampleStatsPage = lazy(() => import('./pages/SampleStatsPage'));
const RdRecordsPage = lazy(() => import('./pages/RdRecordsPage'));
const StatsPage = lazy(() => import('./pages/StatsPage'));
const WorkloadReportPage = lazy(() => import('./pages/WorkloadReportPage'));
const WorkloadApiPage = lazy(() => import('./pages/WorkloadApiPage'));
const MaterialsSsoConfigPage = lazy(() => import('./pages/MaterialsSsoConfigPage'));
const OnlineUpdatePage = lazy(() => import('./pages/OnlineUpdatePage'));
const TourAdminPage = lazy(() => import('./pages/TourAdminPage'));
const ManagePage = lazy(() => import('./pages/ManagePage'));
const AdminRolesPage = lazy(() => import('./pages/AdminRolesPage'));
const HelpPage = lazy(() => import('./pages/HelpPage'));
const SampleInfoHome = lazy(() => import('./pages/SampleInfoHome'));
const SampleInfoEntry = lazy(() => import('./pages/SampleInfoEntry'));
const SampleInfoStatsPage = lazy(() => import('./pages/SampleInfoStatsPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const DataGovernancePage = lazy(() => import('./pages/DataGovernancePage'));
const NotificationPage = lazy(() => import('./pages/NotificationPage'));
const AnnouncementAdminPage = lazy(() => import('./pages/AnnouncementAdminPage'));
const MyNotificationsPage = lazy(() => import('./pages/MyNotificationsPage'));
const PersonnelChangePage = lazy(() => import('./pages/PersonnelChangePage'));

const RouteFallback: React.FC = () => (
  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '40vh' }}>
    <CircularProgress size={28} />
  </Box>
);

interface ErrorBoundaryState { hasError: boolean; error: Error | null; }
class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };
  static getDerivedStateFromError(error: Error): ErrorBoundaryState { return { hasError: true, error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('ErrorBoundary caught error:', error, info); }
  render() { if (this.state.hasError) return <div style={{ padding: '2rem', textAlign: 'center', marginTop: '20vh' }}><h1>页面出错了</h1><p style={{ color: '#666', margin: '1rem 0' }}>{this.state.error?.message}</p><button onClick={() => this.setState({ hasError: false, error: null })} style={{ padding: '0.5rem 1.5rem', fontSize: FONT.md, cursor: 'pointer', borderRadius: '2px', border: '1px solid #667eea', background: '#667eea', color: '#fff' }}>重试</button></div>; return this.props.children; }
}

const NotFoundPage: React.FC = () => <div style={{ padding: '2rem', textAlign: 'center', marginTop: '10vh' }}><h1 style={{ fontSize: '4rem', color: '#ccc', margin: 0 }}>404</h1><p style={{ color: '#666', marginTop: '1rem' }}>页面未找到</p></div>;

const RequireAuth: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { isLoggedIn } = useUser();
  if (!isLoggedIn) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

const App: React.FC = () => (<ErrorBoundary><UserProvider><UiDisplayProvider><Suspense fallback={<RouteFallback />}><Routes><Route element={<ManagementProvider><TourProvider><Layout /></TourProvider></ManagementProvider>}>
  <Route path="/login" element={<Box sx={{ position: 'fixed', inset: 0, zIndex: 9999 }}><LoginPage /></Box>} />
  <Route path="/" element={<RequireAuth><HomePage /></RequireAuth>} />

  <Route path="/sample" element={<ProtectedRoute requirePermission="entry:sample"><SamplePortal /></ProtectedRoute>} />
  <Route path="/sample/:groupId" element={<ProtectedRoute requirePermission="entry:sample"><SampleEntryPage /></ProtectedRoute>} />
  <Route path="/sample/stats" element={<ProtectedRoute requirePermission="stats:portal:rd"><SampleStatsPage /></ProtectedRoute>} />
  <Route path="/sample-records" element={<ProtectedRoute requirePermission={["entry:sample", "records:rd:view-all", "records:rd:view-lab"]}><RdRecordsPage /></ProtectedRoute>} />

  <Route path="/sample-info" element={<ProtectedRoute><SampleInfoHome /></ProtectedRoute>} />
  <Route path="/sample-info/entry" element={<ProtectedRoute requirePermission="entry:sample-info"><SampleInfoEntry /></ProtectedRoute>} />
  <Route path="/sample-info/stats" element={<ProtectedRoute requirePermission="stats:portal:sample-info"><SampleInfoStatsPage /></ProtectedRoute>} />

  <Route path="/workload" element={<ProtectedRoute requirePermission="entry:workload"><WorkloadPortal /></ProtectedRoute>} />
  <Route path="/auxiliary" element={<ProtectedRoute requirePermission={["entry:auxiliary", "records:auxiliary:manage", "manage:auxiliary"]}><AuxiliaryWorkPage /></ProtectedRoute>} />
  <Route path="/entry/:groupId" element={<ProtectedRoute requirePermission={["entry:workload", "records:rd:view-work-lab"]}><EntryPage /></ProtectedRoute>} />
  <Route path="/stats" element={<ProtectedRoute requirePermission="stats:portal:workload"><StatsPage /></ProtectedRoute>} />
  <Route path="/stats/workload" element={<ProtectedRoute requirePermission="stats:portal:workload"><WorkloadReportPage /></ProtectedRoute>} />
  <Route path="/help" element={<ProtectedRoute requirePermission="help:view"><HelpPage /></ProtectedRoute>} />
  <Route path="/personnel-change" element={<ProtectedRoute><PersonnelChangePage /></ProtectedRoute>} />
  <Route path="/notifications" element={<ProtectedRoute><MyNotificationsPage /></ProtectedRoute>} />

  <Route path="/manage" element={<ProtectedRoute requireManage><ManagePage /></ProtectedRoute>} />
  <Route path="/manage/data-governance" element={<ProtectedRoute requirePermission="manage:data-governance:view"><DataGovernancePage /></ProtectedRoute>} />
  <Route path="/manage/workload-api" element={<ProtectedRoute requireAdmin><WorkloadApiPage /></ProtectedRoute>} />
  <Route path="/manage/materials-sso" element={<ProtectedRoute requireAdmin><MaterialsSsoConfigPage /></ProtectedRoute>} />
  <Route path="/manage/online-update" element={<ProtectedRoute requirePersonalSystemAdmin><OnlineUpdatePage /></ProtectedRoute>} />
  <Route path="/manage/tours" element={<ProtectedRoute requireAdmin><TourAdminPage /></ProtectedRoute>} />
  <Route path="/manage/notifications" element={<ProtectedRoute requirePermission="manage:notifications"><NotificationPage /></ProtectedRoute>} />
  <Route path="/manage/announcements" element={<ProtectedRoute requirePermission="manage:settings"><AnnouncementAdminPage /></ProtectedRoute>} />
  <Route path="/manage/:section" element={<ProtectedRoute requireManage><ManagePage /></ProtectedRoute>} />
  <Route path="/manage/roles" element={<ProtectedRoute requirePermission="manage:roles"><AdminRolesPage /></ProtectedRoute>} />
  <Route path="/manage/auxiliary" element={<ProtectedRoute requirePermission="manage:auxiliary"><AuxiliaryWorkPage management /></ProtectedRoute>} />
  <Route path="/admin/roles" element={<ProtectedRoute requirePermission="manage:roles"><AdminRolesPage /></ProtectedRoute>} />

  <Route path="/404" element={<NotFoundPage />} />
  <Route path="*" element={<Navigate to="/404" replace />} />
</Route></Routes></Suspense></UiDisplayProvider></UserProvider></ErrorBoundary>);
export default App;
