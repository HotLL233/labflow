import { client, downloadFile } from './http';
import type {
  ApiResponse,
  Division,
  ImportMapping,
  ImportSummary,
  Instrument,
  MasterDataPreview,
  MasterImportMode,
  MasterImportPreview,
  MasterImportResult,
  Method,
  MethodType,
  MethodTypeVisibility,
  Project,
  ProjectGroup,
} from '../types';

// --- Inline session-isolated SWR/TTL cache (45s) for master data reads ---
// Kept inline so node tests evaluating this file with a `./http`-only stub keep working.
const MASTER_CACHE_TTL_MS = 45_000;
const masterCache = new Map<string, { value: unknown; expiresAt: number }>();
const masterInFlight = new Map<string, Promise<unknown>>();
let masterCacheToken: string | null = null;

const readMasterToken = (): string | null => {
  try {
    return typeof localStorage !== 'undefined'
      ? (localStorage.getItem('workload_token') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workload_token') : null))
      : null;
  } catch {
    return null;
  }
};

const syncMasterCacheSession = () => {
  const token = readMasterToken();
  if (token !== masterCacheToken) {
    masterCacheToken = token;
    masterCache.clear();
    masterInFlight.clear();
  }
};

const masterCached = <T,>(key: string, fetcher: () => Promise<T>): Promise<T> => {
  syncMasterCacheSession();
  const hit = masterCache.get(key) as { value: T; expiresAt: number } | undefined;
  if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit.value);
  const inflight = masterInFlight.get(key) as Promise<T> | undefined;
  if (inflight) return inflight;
  const reqToken = masterCacheToken;
  const promise = fetcher()
    .then((result) => {
      if (masterCacheToken === reqToken && masterInFlight.get(key) === promise) {
        masterInFlight.delete(key);
        const code = (result as { code?: number } | null | undefined)?.code;
        if (code === undefined || code === 0) {
          masterCache.set(key, { value: result, expiresAt: Date.now() + MASTER_CACHE_TTL_MS });
        }
      }
      return result;
    })
    .catch((err) => {
      if (masterInFlight.get(key) === promise) masterInFlight.delete(key);
      throw err;
    });
  masterInFlight.set(key, promise);
  return promise;
};

const invalidateMaster = (...prefixes: string[]) => {
  if (prefixes.length === 0) {
    masterCache.clear();
    masterInFlight.clear();
    return;
  }
  for (const key of Array.from(masterCache.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) masterCache.delete(key);
  }
  for (const key of Array.from(masterInFlight.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) masterInFlight.delete(key);
  }
};

// --- Groups ---
export type MasterDataPortal = 'work' | 'rd' | 'sample_info';

export const getGroups = (params?: { portal?: MasterDataPortal }): Promise<ApiResponse<ProjectGroup[]>> =>
  masterCached(`groups:${JSON.stringify(params || {})}`, () => client.get('/groups', { params }).then((r) => r.data));

export const createGroup = (data: { name: string; sort_order?: number; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; division_id?: number | null }): Promise<ApiResponse<ProjectGroup>> =>
  client.post('/groups', data).then((r) => { invalidateMaster('groups:', 'projects:', 'divisions:'); return r.data; });

export const updateGroup = (id: number, data: { name?: string; sort_order?: number; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; division_id?: number | null }): Promise<ApiResponse<ProjectGroup>> =>
  client.put(`/groups/${id}`, data).then((r) => { invalidateMaster('groups:', 'projects:', 'divisions:'); return r.data; });

export const deleteGroup = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/groups/${id}`, { params: { reason } }).then((r) => { invalidateMaster('groups:', 'projects:', 'divisions:'); return r.data; });

// ========== v0.4.24: 浜嬩笟閮?CRUD ==========
export const getDivisions = (params?: { portal?: MasterDataPortal }): Promise<ApiResponse<Division[]>> =>
  masterCached(`divisions:${JSON.stringify(params || {})}`, () => client.get('/divisions', { params }).then((r) => r.data));

export const createDivision = (data: { name: string; code: string; manager_user_id?: number | null; sort_order?: number; color?: string; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; is_active?: boolean }): Promise<ApiResponse<Division>> =>
  client.post('/divisions', data).then((r) => { invalidateMaster('divisions:', 'groups:'); return r.data; });

export const updateDivision = (id: number, data: { name?: string; code?: string; manager_user_id?: number | null; sort_order?: number; color?: string; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; is_active?: boolean }): Promise<ApiResponse<Division>> =>
  client.put(`/divisions/${id}`, data).then((r) => { invalidateMaster('divisions:', 'groups:'); return r.data; });

export const deleteDivision = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/divisions/${id}`, { params: { reason } }).then((r) => { invalidateMaster('divisions:', 'groups:'); return r.data; });

// --- Projects (v0.2.17 绠€鍖? ---
export const getProjects = (params?: { group_id?: number; active_only?: boolean; method_type?: string; status?: 'ongoing' | 'archived' | 'all'; portal?: MasterDataPortal }): Promise<ApiResponse<Project[]>> =>
  masterCached(`projects:${JSON.stringify(params || {})}`, () => client.get('/projects', { params }).then((r) => r.data));

export const createProject = (data: {
  name: string;
  notes?: string;
  full_name?: string;
  sort_order?: number;
  is_active?: boolean;
  show_in_work?: boolean;
  show_in_rd?: boolean;
  show_in_sample_info?: boolean;
  high_item?: string | null;
  project_status?: 'ongoing' | 'archived';
  lab_ids?: number[];
  method_ids?: number[];
  project_division_id?: number | null;
  collaboration_division_ids?: number[];
}): Promise<ApiResponse<Project>> =>
  client.post('/projects', data).then((r) => { invalidateMaster('projects:'); return r.data; });

export const updateProject = (
  id: number,
  data: { name?: string; full_name?: string; notes?: string; sort_order?: number; is_active?: boolean; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; lab_ids?: number[]; method_ids?: number[]; high_item?: string | null; project_status?: 'ongoing' | 'archived'; project_division_id?: number | null; collaboration_division_ids?: number[] }
): Promise<ApiResponse<Project>> =>
  client.put(`/projects/${id}`, data).then((r) => { invalidateMaster('projects:'); return r.data; });

export const deleteProject = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/projects/${id}`, { params: { reason } }).then((r) => { invalidateMaster('projects:'); return r.data; });

export const batchProjectCoefficient = (data: { group_id: number; coefficient: number }): Promise<ApiResponse<number>> =>
  client.put('/projects/batch-coefficient', data).then((r) => { invalidateMaster('projects:'); return r.data; });

// --- Methods (v0.2.17 新增) ---
export const getMethods = (params?: { type_id?: number; portal?: MasterDataPortal; group_id?: number }): Promise<ApiResponse<Method[]>> =>
  masterCached(`methods:${JSON.stringify(params || {})}`, () => client.get('/methods', { params }).then((r) => r.data));

export const createMethod = (data: { name: string; instrument_id: number; full_name?: string; duration_minutes?: number | null; coefficient?: number; multiplier?: number; amount?: number; notes?: string; type_ids?: number[]; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; is_common?: boolean; common_division_ids?: number[] }): Promise<ApiResponse<Method>> =>
  client.post('/methods', data).then((r) => { invalidateMaster('methods:', 'projects:'); return r.data; });

export const updateMethod = (id: number, data: { method_code?: string; name?: string; instrument_id?: number | null; full_name?: string; duration_minutes?: number | null; coefficient?: number; multiplier?: number; amount?: number; notes?: string; is_active?: boolean; type_ids?: number[]; show_in_work?: boolean; show_in_rd?: boolean; show_in_sample_info?: boolean; is_common?: boolean; common_division_ids?: number[] }): Promise<ApiResponse<Method>> =>
  client.put(`/methods/${id}`, data).then((r) => { invalidateMaster('methods:', 'projects:'); return r.data; });

export const deleteMethod = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/methods/${id}`, { params: { reason } }).then((r) => { invalidateMaster('methods:', 'projects:'); return r.data; });

export const getInstruments = (): Promise<ApiResponse<Instrument[]>> =>
  masterCached('instruments:all', () => client.get('/instruments').then((r) => r.data));

export const createInstrument = (data: { code: string; name?: string; instrument_type: string; daily_capacity_minutes?: number; is_active?: boolean; notes?: string }): Promise<ApiResponse<Instrument>> =>
  client.post('/instruments', data).then((r) => { invalidateMaster('instruments:', 'methods:'); return r.data; });

export const updateInstrument = (id: number, data: { code?: string; name?: string; instrument_type?: string; daily_capacity_minutes?: number; is_active?: boolean; notes?: string }): Promise<ApiResponse<Instrument>> =>
  client.put(`/instruments/${id}`, data).then((r) => { invalidateMaster('instruments:', 'methods:'); return r.data; });

export const deleteInstrument = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/instruments/${id}`, { params: { reason } }).then((r) => { invalidateMaster('instruments:', 'methods:'); return r.data; });

export const methodImport = (file: File): Promise<ApiResponse<ImportSummary>> => {
  const fd = new FormData();
  fd.append('file', file);
  return client.post('/methods/import', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => { invalidateMaster(); return r.data; });
};

// v0.2.8: 方法类型（路由移动到 /api/method-types）
export const getMethodTypes = (params?: { portal?: MasterDataPortal; group_id?: number }): Promise<ApiResponse<MethodType[]>> =>
  masterCached(`methodTypes:${JSON.stringify(params || {})}`, () => client.get('/method-types', { params }).then((r) => r.data));

export const createMethodType = (data: { name: string; sort_order?: number }): Promise<ApiResponse<MethodType>> =>
  client.post('/method-types', data).then((r) => { invalidateMaster('methodTypes:', 'methods:'); return r.data; });

export const updateMethodType = (id: number, data: { name?: string; sort_order?: number }): Promise<ApiResponse<MethodType>> =>
  client.put(`/method-types/${id}`, data).then((r) => { invalidateMaster('methodTypes:', 'methods:'); return r.data; });

export const deleteMethodType = (id: number, reason?: string): Promise<ApiResponse<null>> =>
  client.delete(`/method-types/${id}`, { params: { reason } }).then((r) => { invalidateMaster('methodTypes:', 'methods:'); return r.data; });

export const getMethodTypeVisibility = (id: number, portal: 'work' | 'rd' | 'sample_info'): Promise<ApiResponse<MethodTypeVisibility[]>> =>
  client.get(`/method-types/${id}/visibility`, { params: { portal } }).then((r) => r.data);

export const updateMethodTypeVisibility = (id: number, portal: 'work' | 'rd' | 'sample_info', visible_group_ids: number[]): Promise<ApiResponse<MethodTypeVisibility[]>> =>
  client.put(`/method-types/${id}/visibility`, { portal, visible_group_ids }).then((r) => r.data);

// v0.3.0: 瀵煎叆鏄犲皠閰嶇疆
export const getImportMappings = (): Promise<ApiResponse<ImportMapping[]>> =>
  client.get('/import/mappings').then(r => r.data);

// --- Master data import (v0.4.83) ---
export const downloadMasterImportTemplate = async (): Promise<void> => {
  await downloadFile('/api/master-import/template', {}, 'LabFlow-主数据导入模板.xlsx');
};

export const downloadMasterDataExport = (): Promise<void> =>
  downloadFile('/api/master-data/export', {}, `主数据导出_${new Date().toISOString().slice(0, 10)}.xlsx`);

export const getMasterDataPreview = (): Promise<ApiResponse<MasterDataPreview>> =>
  client.get('/master-data/preview').then((r) => r.data);

const masterImportForm = (file: File, mode: MasterImportMode) => {
  const form = new FormData();
  form.append('file', file);
  form.append('mode', mode);
  return form;
};

export const precheckMasterImport = (file: File, mode: MasterImportMode): Promise<ApiResponse<MasterImportPreview>> =>
  client.post('/master-import/precheck', masterImportForm(file, mode), {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data);

export const executeMasterImport = (file: File, mode: MasterImportMode): Promise<ApiResponse<MasterImportResult>> =>
  client.post('/master-import/execute', masterImportForm(file, mode), {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => { invalidateMaster(); return r.data; });
