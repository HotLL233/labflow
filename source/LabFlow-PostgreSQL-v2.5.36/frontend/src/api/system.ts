import { client, requireApiSuccess } from './http';
import type {
  ApiResponse,
  PaginatedResponse,
  SampleRecord,
  SampleStats,
  BackupStatus,
  NotificationChannel,
  NotificationRule,
  NotificationDelivery,
  NotificationSummary,
  NotificationEventStatus,
  NotificationRecipient,
  DingTalkContact,
  InAppNotification,
  NotificationTemplate,
  NotificationTemplateInput,
  NotificationTemplatePreview,
  NotificationInboxPage,
  NotificationRuleTarget,
} from '../types';

export const getServerTime = (): Promise<ApiResponse<{ unix_ms: number; beijing_time: string }>> =>
  client.get('/server-time').then((r) => r.data);

// --- Samples ---
export const getSamples = (params?: { group_id?: number; user_name?: string; page?: number; page_size?: number }): Promise<ApiResponse<PaginatedResponse<SampleRecord>>> =>
  client.get('/samples', { params }).then((r) => r.data);

export const getSample = (id: number): Promise<ApiResponse<SampleRecord>> =>
  client.get(`/samples/${id}`).then((r) => r.data);

export const createSample = (data: { project_id: number; user_name: string; sample_name: string; sample_count: number; submitted_at: string; unit?: string; batch_no?: string; notes?: string }): Promise<ApiResponse<SampleRecord>> =>
  client.post('/samples', data).then((r) => r.data);

export const updateSample = (id: number, data: { sample_name?: string; sample_count?: number; unit?: string; batch_no?: string; notes?: string; submitted_at?: string }): Promise<ApiResponse<SampleRecord>> =>
  client.put(`/samples/${id}`, data).then((r) => r.data);

export const deleteSample = (id: number): Promise<ApiResponse<null>> =>
  client.delete(`/samples/${id}`).then((r) => r.data);

export const restoreSample = (id: number): Promise<ApiResponse<null>> =>
  client.post(`/samples/${id}/restore`).then((r) => r.data);

export const getSampleStats = (params?: { start?: string; end?: string }): Promise<ApiResponse<SampleStats>> =>
  client.get('/samples/stats', { params }).then((r) => r.data);

// --- Auth ---
export const adminLogin = (data: { username: string; password: string; keep_signed_in?: boolean }): Promise<ApiResponse<{ token: string }>> =>
  client.post('/auth/login', data).then((r) => r.data);

// --- Backup ---
export const getBackupStatus = (): Promise<ApiResponse<BackupStatus>> => client.get('/backup/status').then((r) => r.data);
export const getNotificationSummary = (): Promise<ApiResponse<NotificationSummary>> => client.get('/notifications/summary').then(r => r.data);
export const saveNotificationLinkSettings = (public_base_url: string): Promise<ApiResponse<{ public_base_url: string }>> => client.put('/notifications/link-settings', { public_base_url }).then(r => r.data);
export const getNotificationTemplates = (): Promise<ApiResponse<NotificationTemplate[]>> => client.get('/notifications/business-templates').then(r => r.data);
export const updateBusinessNotificationTemplate = (key: string, data: NotificationTemplateInput): Promise<ApiResponse<null>> => client.put(`/notifications/business-templates/${encodeURIComponent(key)}`, data).then(r => r.data);
export const previewBusinessNotificationTemplate = (key: string, data: NotificationTemplateInput): Promise<ApiResponse<NotificationTemplatePreview>> => client.post(`/notifications/business-templates/${encodeURIComponent(key)}/preview`, data).then(r => r.data);
export const getNotificationChannels = (): Promise<ApiResponse<NotificationChannel[]>> => client.get('/notifications/channels').then(r => r.data);
export const createNotificationChannel = (data: { name: string; webhook_url: string; secret?: string; is_active?: boolean }): Promise<ApiResponse<number>> => client.post('/notifications/channels', data).then(r => r.data);
export const updateNotificationChannel = (id: number, data: { name: string; webhook_url?: string; secret?: string; is_active?: boolean }): Promise<ApiResponse<null>> => client.put(`/notifications/channels/${id}`, data).then(r => r.data);
export const deleteNotificationChannel = (id: number): Promise<ApiResponse<null>> => client.delete(`/notifications/channels/${id}`).then(r => r.data);
export const testNotificationChannel = (id: number, mentionUserIds?: number[]): Promise<ApiResponse<string>> => client.post(`/notifications/channels/${id}/test`, mentionUserIds ? { mention_user_ids: mentionUserIds } : undefined).then(r => r.data);
export const getDingTalkContacts = (): Promise<ApiResponse<DingTalkContact[]>> => client.get('/notifications/dingtalk-contacts').then(r => r.data);
export const saveDingTalkContact = (id: number, mobile: string): Promise<ApiResponse<null>> => client.put(`/notifications/dingtalk-contacts/${id}`, { mobile }).then(r => r.data);
export const getNotificationRules = (): Promise<ApiResponse<NotificationRule[]>> => client.get('/notifications/rules').then(r => r.data);
type NotificationTargetKind = NotificationRuleTarget['target_kind'];
export const createNotificationRule = (data: { name: string; group_id?: number | null; group_ids?: number[]; project_name?: string; detection_type?: string; sample_info_type_key?: string; targets: { target_kind: NotificationTargetKind; sample_info_type_key: string }[]; channel_id?: number | null; recipient_user_ids: number[]; dingtalk_mention_user_ids?: number[]; dingtalk_follow_recipients?: boolean; is_default?: boolean; is_active?: boolean }): Promise<ApiResponse<number>> => client.post('/notifications/rules', data).then(r => r.data);
export const updateNotificationRule = (id: number, data: { name: string; group_id?: number | null; group_ids?: number[]; project_name?: string; detection_type?: string; sample_info_type_key?: string; targets: { target_kind: NotificationTargetKind; sample_info_type_key: string }[]; channel_id?: number | null; recipient_user_ids: number[]; dingtalk_mention_user_ids?: number[]; dingtalk_follow_recipients?: boolean; is_default?: boolean; is_active?: boolean }): Promise<ApiResponse<null>> => client.put(`/notifications/rules/${id}`, data).then(r => r.data);
export const deleteNotificationRule = (id: number): Promise<ApiResponse<null>> => client.delete(`/notifications/rules/${id}`).then(r => r.data);
export const getNotificationDeliveries = (): Promise<ApiResponse<NotificationDelivery[]>> => client.get('/notifications/deliveries').then(r => r.data);
export const getNotificationDeliveryPage = (params: { page: number; page_size: number; event_id?: number; start_date?: string; end_date?: string }): Promise<ApiResponse<PaginatedResponse<NotificationDelivery>>> => client.get('/notifications/deliveries/page', { params }).then(r => r.data);
export const getNotificationEvents = (params?: { status?: string; keyword?: string }): Promise<ApiResponse<NotificationEventStatus[]>> => client.get('/notifications/events', { params }).then(r => r.data);
export const getNotificationRecipients = (): Promise<ApiResponse<NotificationRecipient[]>> => client.get('/notifications/recipients').then(r => r.data);
export const retryNotificationEvent = (id: number, reason: string): Promise<ApiResponse<null>> => client.post(`/notifications/events/${id}/retry`, { reason }).then(r => r.data);
export const processNotifications = (): Promise<ApiResponse<string>> => client.post('/notifications/process').then(r => r.data);
export const getNotificationContentTemplate = (eventKey: string): Promise<ApiResponse<{ event_key: string; title: string; footer: string; fields: any[]; available_fields: { key: string; label: string }[] }>> => client.get(`/notifications/content-template/${eventKey}`).then(r => r.data);
export const updateNotificationContentTemplate = (eventKey: string, data: { title: string; footer: string; fields: any[] }): Promise<ApiResponse<null>> => client.put(`/notifications/content-template/${eventKey}`, data).then(r => r.data);
export const getNotificationInbox = (): Promise<ApiResponse<InAppNotification[]>> => client.get('/notifications/inbox').then(r => r.data);
export const getNotificationInboxPage = (params: { page: number; page_size: number; only_unread?: boolean; keyword?: string }): Promise<ApiResponse<NotificationInboxPage>> => client.get('/notifications/inbox/page', { params }).then(r => r.data);
export const INBOX_CHANGED = 'labflow-inbox-changed';
export const getNotificationUnreadCount = (): Promise<ApiResponse<number>> => client.get('/notifications/inbox/unread-count').then(r => r.data);
export const markNotificationRead = (id: number): Promise<ApiResponse<null>> => client.put(`/notifications/inbox/${id}/read`).then(r => {
  if (r.data.code === 0) window.dispatchEvent(new Event(INBOX_CHANGED));
  return r.data;
});
export const markAllNotificationsRead = (): Promise<ApiResponse<number>> => client.put('/notifications/inbox/read-all').then(r => {
  if (r.data.code === 0) window.dispatchEvent(new Event(INBOX_CHANGED));
  return r.data;
});
export const backupNow = (): Promise<ApiResponse<string>> => client.post('/backup/now').then((r) => r.data);
export const getBackupConfig = (): Promise<ApiResponse<{ enabled: boolean; interval_hours: number; max_backup_count: number; mode: 'database' | 'full'; sync_dir?: string | null }>> => client.get('/backup/config').then((r) => r.data);
export const updateBackupConfig = (data: { enabled: boolean; interval_hours: number; max_backup_count?: number; mode?: 'database' | 'full'; sync_dir?: string | null }): Promise<ApiResponse<string>> => client.put('/backup/config', data).then((r) => {
  requireApiSuccess(r.data, '备份设置保存失败');
  return r.data;
});
export const testBackupSync = (sync_dir: string): Promise<ApiResponse<string>> => client.post('/backup/test-sync', { sync_dir }).then((r) => r.data);
export const deleteBackup = (filename: string, reason?: string): Promise<ApiResponse<string>> =>
  client.delete(`/backup/file/${encodeURIComponent(filename)}`, { params: { reason } }).then((r) => r.data);
export const restoreBackup = (file: File): Promise<ApiResponse<string>> => { const fd = new FormData(); fd.append('file', file); return client.post('/backup/restore', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data); };
export const restoreBackupFile = (filename: string): Promise<ApiResponse<string>> => client.post(`/backup/restore/${encodeURIComponent(filename)}`).then((r) => r.data);
export const restartAfterRestore = (): Promise<ApiResponse<string>> => client.post('/backup/restart').then((r) => r.data);
