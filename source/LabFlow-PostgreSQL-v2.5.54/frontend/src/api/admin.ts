import { client, downloadFile } from './http';
import type { PermissionDef } from '../constants/permissions';
import type {
  ApiResponse,
  PaginatedResponse,
  User,
  LoginRequest,
  LoginResponse,
  UserUpdate,
  UserSession,
  RoleTemplate,
  RoleWithPermissions,
  RolePurpose,
  RoleMemberSummary,
  UserRoleOption,
  RoleTemplateCreate,
  RoleTemplateUpdate,
  EffectivePermissions,
  CurrentRoleDataScopeSummary,
  RdRecordColumn, RdRecordColumnInput,
  SystemSetting,
  GovernanceModule,
  GovernanceSummary,
  GovernanceImportPreview,
  GovernancePurgePreview,
  GovernancePurgeResult,
  WorkloadCoefficientPreview,
  WorkloadCoefficientCorrectionResult,
  HighItemSyncPreview,
  HighItemSyncTarget,
  HighItemSyncResult,
  TrashEntry,
  TrashPrecheck,
  LogMaintenanceStatus,
  LogMaintenancePolicyView,
  MaintenanceJobResult,
  LogArchiveBatch,
  AuditLog,
} from '../types';

export const createUser = (data: { username: string; employee_no?: string | null; password: string; division_id?: number | null; primary_division_id?: number | null; group_id?: number | null; division_ids?: number[]; business_division_ids?: number[]; group_ids?: number[]; role_id?: number | null; role_ids?: number[]; require_actual_submitter?: boolean }): Promise<ApiResponse<User>> =>
  client.post('/users', data).then(r => r.data);

export const userLogin = (data: LoginRequest): Promise<ApiResponse<LoginResponse>> =>
  client.post('/users/login', data).then(r => r.data);

export const userMe = (): Promise<ApiResponse<User>> =>
  client.get('/users/me').then(r => r.data);

export const requestEmployeeNo = (employeeNo: string | null): Promise<ApiResponse<User>> =>
  client.put('/users/me/employee-no-request', { employee_no: employeeNo }).then(r => r.data);

export const reviewEmployeeNo = (id: number, expected: string, approve: boolean): Promise<ApiResponse<null>> =>
  client.post(`/users/${id}/employee-no-review`, { pending_employee_no: expected, approve }).then(r => r.data);

export const userList = (): Promise<ApiResponse<User[]>> =>
  client.get('/users').then(r => r.data);

export const getUserRoleOptions = (): Promise<ApiResponse<UserRoleOption[]>> =>
  client.get('/users/role-options').then(r => r.data);

export const updateUser = (id: number, data: UserUpdate): Promise<ApiResponse<User>> =>
  client.put(`/users/${id}`, data).then(r => r.data);

export const deleteUser = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/users/${id}`, { params: { reason } }).then(r => r.data);

// ========== v0.4.32: 瑙掕壊锛堢敤鎴峰垎绾э級API ==========
export const getRoles = (): Promise<ApiResponse<RoleWithPermissions[]>> =>
  client.get('/roles').then((r) => r.data);

export const getRoleTemplates = (): Promise<ApiResponse<RoleTemplate[]>> =>
  client.get('/role-templates').then((r) => r.data);

export const createRoleTemplate = (data: RoleTemplateCreate): Promise<ApiResponse<RoleTemplate>> =>
  client.post('/role-templates', data).then(r => r.data);

export const updateRoleTemplate = (id: number, data: RoleTemplateUpdate): Promise<ApiResponse<RoleTemplate>> =>
  client.put(`/role-templates/${id}`, data).then(r => r.data);

export const getRoleMembers = (): Promise<ApiResponse<RoleMemberSummary[]>> =>
  client.get('/roles/members').then(r => r.data);

export const createRole = (data: { name: string; description?: string; sort_order?: number; permissions?: string[]; template_id?: number | null; role_purpose?: RolePurpose; template_revision?: string; permissions_override?: boolean }): Promise<ApiResponse<RoleWithPermissions>> =>
  client.post('/roles', data).then((r) => r.data);

export const updateRole = (id: number, data: { name?: string; description?: string; sort_order?: number }): Promise<ApiResponse<RoleWithPermissions>> =>
  client.put(`/roles/${id}`, data).then((r) => r.data);

export const deleteRole = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/roles/${id}`, { params: { reason } }).then((r) => r.data);

export const setRolePermissions = (id: number, permissions: string[]): Promise<ApiResponse<RoleWithPermissions>> =>
  client.put(`/roles/${id}/permissions`, { permissions }).then((r) => r.data);

export const setRoleDataScopes = (id: number, data: { division_ids: number[]; work_division_ids: number[]; sample_info_type_keys: string[] }): Promise<ApiResponse<RoleWithPermissions>> =>
  client.put(`/roles/${id}/data-scopes`, data).then((r) => r.data);

export const setRoleConfiguration = (id: number, data: { expected_revision: string; permissions: string[]; division_ids: number[]; work_division_ids: number[]; sample_info_type_keys: string[]; role_purpose?: RolePurpose; name?: string; description?: string; sort_order?: number }): Promise<ApiResponse<RoleWithPermissions>> =>
  client.put(`/roles/${id}/configuration`, data).then(r => r.data);

export const previewRoleConfiguration = (id: number, data: Parameters<typeof setRoleConfiguration>[1]): Promise<ApiResponse<RoleWithPermissions>> =>
  client.post(`/roles/${id}/configuration/preview`, data).then(r => r.data);

export const getEffectivePermissions = (id: number): Promise<ApiResponse<EffectivePermissions>> =>
  client.get(`/users/${id}/effective-permissions`).then(r => r.data);

export const getCurrentRoleDataScopes = (): Promise<ApiResponse<CurrentRoleDataScopeSummary>> =>
  client.get('/roles/current-data-scopes').then((r) => r.data);

export const getPermissionWhitelist = (): Promise<ApiResponse<PermissionDef[]>> =>
  client.get('/roles/permissions').then((r) => r.data);

export const userLogout = (): Promise<ApiResponse<null>> =>
  client.post('/users/logout').then(r => r.data);

export const getUserSessions = (): Promise<ApiResponse<UserSession[]>> =>
  client.get('/sessions').then(r => r.data);

export const cleanupExpiredSessions = (): Promise<ApiResponse<number>> =>
  client.delete('/sessions/expired').then(r => r.data);

// v0.4.28: 淇敼瀵嗙爜
export const changePassword = (data: { old_password: string; new_password: string }): Promise<ApiResponse<null>> =>
  client.put('/users/change-password', data).then(r => r.data);

// ========== v0.4.27-A: 閮ㄩ棬鍏宠仈瀹為獙瀹?==========
export const setDivisionLabs = (divisionId: number, groupIds: number[]): Promise<ApiResponse<null>> =>
  client.put(`/divisions/${divisionId}/labs`, { group_ids: groupIds }).then(r => r.data);

// ========== v0.4.33: 鐮斿彂閫佹牱鍒楅厤缃?API ==========
export const getRdRecordColumns = (): Promise<ApiResponse<RdRecordColumn[]>> =>
  client.get('/rd-record-columns').then(r => r.data);

export const createRdRecordColumn = (data: RdRecordColumnInput): Promise<ApiResponse<RdRecordColumn>> =>
  client.post('/rd-record-columns', data).then(r => r.data);

export const updateRdRecordColumn = (id: number, data: Partial<RdRecordColumnInput>): Promise<ApiResponse<RdRecordColumn>> =>
  client.put(`/rd-record-columns/${id}`, data).then(r => r.data);

export const reorderRdRecordColumns = (ids: number[]): Promise<ApiResponse<RdRecordColumn[]>> =>
  client.put('/rd-record-columns/reorder', ids).then(r => r.data);

export const deleteRdRecordColumn = (id: number): Promise<ApiResponse<null>> =>
  client.delete(`/rd-record-columns/${id}`).then(r => r.data);

// ========== v0.4.35: 鍏?UI 鑷畾涔夌郴缁?API ==========
export const getSettings = (): Promise<ApiResponse<SystemSetting[]>> =>
  client.get('/settings').then(r => r.data);

const settingRequests = new Map<string, Promise<ApiResponse<SystemSetting>>>();
const settingRequestKey = (key: string) => `${typeof window === 'undefined' ? '' : localStorage.getItem('workload_token') || sessionStorage.getItem('workload_token') || ''}:${key}`;

export const getSetting = (key: string): Promise<ApiResponse<SystemSetting>> => {
  const requestKey = settingRequestKey(key);
  const existing = settingRequests.get(requestKey);
  if (existing) return existing;
  const request: Promise<ApiResponse<SystemSetting>> = client.get(`/settings/${key}`).then(r => r.data).finally(() => {
    if (settingRequests.get(requestKey) === request) settingRequests.delete(requestKey);
  });
  settingRequests.set(requestKey, request);
  return request;
};

export const updateSetting = (key: string, value: any): Promise<ApiResponse<SystemSetting>> =>
  client.put(`/settings/${key}`, { value }).then(r => {
    if (r.data.code === 0) {
      settingRequests.delete(settingRequestKey(key));
      window.dispatchEvent(new CustomEvent('labflow-setting-updated', { detail: key }));
    }
    return r.data;
  });

// ========== v0.4.63: 瀵煎叆鐢ㄦ埛 API ==========
export const downloadUserImportTemplate = async (): Promise<void> => {
  let version = 'current';
  try {
    const response = await client.get<{ version?: string }>('/version');
    if (response.data?.version) version = response.data.version;
  } catch {
    // The server response supplies the authoritative filename when available.
  }
  await downloadFile('/api/users/import/template', {}, `用户导入模板_v${version}.xlsx`);
};
export const downloadUsers = (): Promise<void> =>
  downloadFile('/api/users/export', {}, `用户列表_v${new Date().toISOString().slice(0, 10)}.xlsx`);

export const importUsers = (file: File, updateExisting = false, previewOnly = false): Promise<ApiResponse<any>> => {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('update_existing', String(updateExisting));
  if (previewOnly) fd.append('preview_only', 'true');
  return client.post('/users/import', fd).then(r => r.data);
};

// ========== v0.4.103: 业务数据治理 ==========
export const getGovernanceSummary = (): Promise<ApiResponse<GovernanceSummary>> =>
  client.get('/data-governance/summary').then((r) => r.data);

export const clearFailedPreviewCache = (): Promise<ApiResponse<{ cleared: number }>> =>
  client.post('/sample-info/attachments/preview-failures/clear').then((r) => r.data);

export const downloadGovernanceTemplate = (module: GovernanceModule): Promise<void> =>
  downloadFile(`/api/data-governance/${module}/template`, {}, `${module}_数据治理导入模板_v0.4.105.xlsx`);

const governanceImport = (
  module: GovernanceModule,
  file: File,
  endpoint: 'import/precheck' | 'import',
): Promise<ApiResponse<GovernanceImportPreview>> => {
  const form = new FormData();
  form.append('file', file);
  return client.post(`/data-governance/${module}/${endpoint}`, form).then((r) => r.data);
};

export const precheckGovernanceImport = (module: GovernanceModule, file: File): Promise<ApiResponse<GovernanceImportPreview>> =>
  governanceImport(module, file, 'import/precheck');

export const executeGovernanceImport = (module: GovernanceModule, file: File): Promise<ApiResponse<GovernanceImportPreview>> =>
  governanceImport(module, file, 'import');

export const exportGovernanceData = (module: GovernanceModule, start: string, end: string): Promise<void> =>
  downloadFile(`/api/data-governance/${module}/export`, { start, end }, `${module}_原始记录_${start}_${end}.zip`);

export const precheckGovernancePurge = (module: GovernanceModule, start: string, end: string): Promise<ApiResponse<GovernancePurgePreview>> =>
  client.post(`/data-governance/${module}/purge/precheck`, { start, end }).then((r) => r.data);

export const executeGovernancePurge = (
  module: GovernanceModule,
  data: { start: string; end: string; confirmation_token: string; admin_username: string; admin_password: string },
): Promise<ApiResponse<GovernancePurgeResult>> =>
  client.post(`/data-governance/${module}/purge`, data).then((r) => r.data);

export const previewWorkloadCoefficients = (params: { start: string; end: string; keyword?: string; page: number; page_size: number }, signal?: AbortSignal): Promise<ApiResponse<WorkloadCoefficientPreview>> =>
  client.get('/data-governance/work/coefficient/preview', { params, signal }).then(r => r.data);

export const applyWorkloadCoefficients = (data: { confirmation_token: string; record_ids: number[]; reason: string }): Promise<ApiResponse<WorkloadCoefficientCorrectionResult>> =>
  client.post('/data-governance/work/coefficient/apply', data).then(r => r.data);

export const previewHistoricalHighItems = (
  params: { module?: 'all' | 'work' | 'rd' | 'step'; start?: string; end?: string; project_id?: number; keyword?: string; page: number; page_size: number },
  signal?: AbortSignal,
): Promise<ApiResponse<HighItemSyncPreview>> =>
  client.get('/data-governance/high-item/preview', { params, signal }).then(r => r.data);

export const applyHistoricalHighItems = (
  data: { confirmation_token: string; items: HighItemSyncTarget[]; reason: string },
): Promise<ApiResponse<HighItemSyncResult>> =>
  client.post('/data-governance/high-item/apply', data).then(r => r.data);

// ========== v0.4.105: 统一回收站 ==========
export const getTrashEntries = (params: {
  category?: string;
  module?: string;
  keyword?: string;
  page?: number;
  page_size?: number;
} = {}): Promise<ApiResponse<PaginatedResponse<TrashEntry>>> =>
  client.get('/trash', { params }).then((r) => r.data);

export const getTrashPrecheck = (
  tableName: string,
  recordId: number,
): Promise<ApiResponse<TrashPrecheck>> =>
  client.get(`/trash/precheck/${encodeURIComponent(tableName)}/${recordId}`).then((r) => r.data);

export const restoreTrashEntry = (id: number): Promise<ApiResponse<TrashEntry>> =>
  client.post(`/trash/${id}/restore`).then((r) => r.data);

export const purgeTrashEntry = (
  id: number,
  data: { admin_username: string; admin_password: string },
): Promise<ApiResponse<TrashEntry>> =>
  client.post(`/trash/${id}/purge`, data).then((r) => r.data);
export const purgeTrashEntries = (ids: number[], data: { admin_username: string; admin_password: string }): Promise<ApiResponse<TrashEntry[]>> =>
  client.post('/trash/purge-batch', { ids, ...data }).then((r) => r.data);

// ========== v1.0.1: 日志留存与数据库维护 ==========
export const getLogMaintenanceStatus = (): Promise<ApiResponse<LogMaintenanceStatus>> =>
  client.get('/log-maintenance/status').then((r) => r.data);

export const getLogMaintenancePolicy = (): Promise<ApiResponse<LogMaintenancePolicyView>> =>
  client.get('/log-maintenance/policy').then((r) => r.data);

export const updateLogMaintenancePolicy = (data: LogMaintenancePolicyView): Promise<ApiResponse<LogMaintenancePolicyView>> =>
  client.put('/log-maintenance/policy', data).then((r) => r.data);

export const runLogMaintenance = (job: 'session-cleanup' | 'runtime-log-archive' | 'audit-archive' | 'database-maintenance'): Promise<ApiResponse<MaintenanceJobResult>> =>
  client.post(`/log-maintenance/run/${job}`).then((r) => r.data);

export const verifyLogArchive = (id: number): Promise<ApiResponse<LogArchiveBatch>> =>
  client.post(`/log-maintenance/archives/${id}/verify`).then((r) => r.data);

export const getLogArchiveEntries = (id: number, params: { page: number; page_size: number; keyword?: string; start_date?: string; end_date?: string }): Promise<ApiResponse<PaginatedResponse<AuditLog>>> =>
  client.get(`/log-maintenance/archives/${id}/entries`, { params }).then(r => r.data);

export const getLogArchivePage = (params: { page: number; page_size: number; keyword?: string }): Promise<ApiResponse<PaginatedResponse<LogArchiveBatch>>> =>
  client.get('/log-maintenance/archives/page', { params }).then(r => r.data);

export const downloadLogArchive = (id: number): Promise<void> =>
  downloadFile(`/api/log-maintenance/archives/${id}/download`, {}, `labflow-log-archive-${id}.zip`);

// ========== v2.5.54: 个人账号云端表格样式偏好 ==========
export interface UserTableStylePayload {
  module_key: string;
  value: Record<string, unknown>;
  updated_at: string;
}

export const getUserTableStyle = (moduleKey: string): Promise<ApiResponse<UserTableStylePayload | null>> =>
  client.get(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}`).then((r) => r.data);

export const saveUserTableStyle = (moduleKey: string, value: unknown): Promise<ApiResponse<UserTableStylePayload>> =>
  client.put(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}`, { value }).then((r) => r.data);

export const deleteUserTableStyle = (moduleKey: string): Promise<ApiResponse<null>> =>
  client.delete(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}`).then((r) => r.data);

export interface UserTableStylePreset {
  id: number;
  module_key: string;
  name: string;
  value: Record<string, unknown>;
  updated_at: string;
}

export const listUserTableStylePresets = (moduleKey: string): Promise<ApiResponse<UserTableStylePreset[]>> =>
  client.get(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}/presets`).then((r) => r.data);

export const saveUserTableStylePreset = (
  moduleKey: string,
  payload: { id?: number; name: string; value: unknown },
): Promise<ApiResponse<UserTableStylePreset>> =>
  client.post(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}/presets`, payload).then((r) => r.data);

export const deleteUserTableStylePreset = (moduleKey: string, id: number): Promise<ApiResponse<null>> =>
  client.delete(`/user-preferences/table-style/${encodeURIComponent(moduleKey)}/presets/${id}`).then((r) => r.data);
