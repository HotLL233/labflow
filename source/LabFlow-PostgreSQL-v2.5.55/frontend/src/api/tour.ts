import { client, requireApiSuccess } from './http';

export const TOUR_POLICY_SETTING_KEY = 'tour-policy';

export type TourAudienceMode = 'default' | 'roles' | 'all';

export interface TourChapterAccessPolicy {
  enabled?: boolean;
  auto_flow?: boolean;
  audience_mode?: TourAudienceMode;
  role_ids?: number[];
}

export interface TourGlobalPolicy {
  version: number;
  global_enabled: boolean;
  auto_popup_enabled: boolean;
  chapters: Record<string, TourChapterAccessPolicy>;
}

export const DEFAULT_TOUR_POLICY: TourGlobalPolicy = {
  version: 1,
  global_enabled: true,
  auto_popup_enabled: true,
  chapters: {},
};

export function normalizeTourPolicy(raw: unknown): TourGlobalPolicy {
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== 'object') {
    return { ...DEFAULT_TOUR_POLICY, chapters: {} };
  }
  const chapters: Record<string, TourChapterAccessPolicy> = {};
  if (obj.chapters && typeof obj.chapters === 'object') {
    for (const [id, entry] of Object.entries(obj.chapters as Record<string, any>)) {
      if (!id || !entry || typeof entry !== 'object') continue;
      const clean: TourChapterAccessPolicy = {};
      if (typeof entry.enabled === 'boolean') clean.enabled = entry.enabled;
      if (typeof entry.auto_flow === 'boolean') clean.auto_flow = entry.auto_flow;
      if (entry.audience_mode === 'default' || entry.audience_mode === 'roles' || entry.audience_mode === 'all') {
        clean.audience_mode = entry.audience_mode;
      }
      if (Array.isArray(entry.role_ids)) {
        clean.role_ids = Array.from(
          new Set(entry.role_ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)),
        );
      }
      if (Object.keys(clean).length > 0) {
        chapters[id] = clean;
      }
    }
  }
  return {
    version: typeof obj.version === 'number' && obj.version > 0 ? obj.version : 1,
    global_enabled: typeof obj.global_enabled === 'boolean' ? obj.global_enabled : true,
    auto_popup_enabled: typeof obj.auto_popup_enabled === 'boolean' ? obj.auto_popup_enabled : true,
    chapters,
  };
}

export async function getTourPolicy(): Promise<TourGlobalPolicy> {
  const response = await client.get(`/settings/${TOUR_POLICY_SETTING_KEY}`);
  const data = response.data?.data;
  if (!data || data.value == null) return { ...DEFAULT_TOUR_POLICY, chapters: {} };
  return normalizeTourPolicy(data.value);
}

export async function saveTourPolicy(policy: TourGlobalPolicy): Promise<TourGlobalPolicy> {
  const normalized = normalizeTourPolicy(policy);
  const response = await client.put(`/settings/${TOUR_POLICY_SETTING_KEY}`, { value: normalized });
  requireApiSuccess(response.data, '保存向导策略失败');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('labflow-setting-updated', { detail: TOUR_POLICY_SETTING_KEY }));
  }
  return normalized;
}

export interface TourStatePayload {
  version: number;
  dismissed: boolean;
  completed_chapters: string[];
}

export interface TourStepDto {
  id: string;
  route: string;
  selector?: string | null;
  title: string;
  body: string;
  required?: boolean;
  interactive?: boolean;
  how?: string | null;
  example?: string | null;
  pitfall?: string | null;
  require_perm?: string[] | null;
  require_rd_public?: boolean;
  require_analysis_public?: boolean;
  hint?: string | null;
}

export interface TourChapterDto {
  chapter_id: string;
  is_builtin: boolean;
  title: string;
  tag: string;
  description: string;
  require_perms: string[];
  steps: TourStepDto[];
  include_in_auto_flow: boolean;
  is_enabled: boolean;
  sort_order: number;
  revision_no: number;
  revision_count: number;
  updated_by: string;
  updated_at: string;
}

export interface TourChapterSnapshotDto {
  chapter_id: string;
  is_builtin: boolean;
  title: string;
  tag: string;
  description: string;
  require_perms: string[];
  steps: TourStepDto[];
  include_in_auto_flow: boolean;
  is_enabled: boolean;
  sort_order: number;
}

export interface TourChapterUpsertPayload {
  chapter_id?: string;
  is_builtin: boolean;
  title: string;
  tag: string;
  description: string;
  require_perms: string[];
  steps: TourStepDto[];
  include_in_auto_flow: boolean;
  is_enabled: boolean;
  sort_order: number;
  change_note?: string;
  baseline_snapshot?: TourChapterSnapshotDto;
}

export interface TourChapterRevisionDto {
  id: number;
  chapter_id: string;
  revision_no: number;
  is_builtin: boolean;
  snapshot: TourChapterSnapshotDto;
  change_note: string;
  saved_by: string;
  saved_at: string;
}

export interface TourChaptersBundleDto {
  chapters: TourChapterDto[];
  revision_counts: Record<string, number>;
}

export async function getTourState(): Promise<TourStatePayload> {
  const response = await client.get('/users/me/tour-state');
  const data = requireApiSuccess(response.data) as Partial<TourStatePayload> | undefined;
  return {
    version: data?.version || 1,
    dismissed: Boolean(data?.dismissed),
    completed_chapters: Array.isArray(data?.completed_chapters) ? data.completed_chapters : [],
  };
}

export async function saveTourState(payload: TourStatePayload): Promise<TourStatePayload> {
  const response = await client.put('/users/me/tour-state', payload);
  const data = requireApiSuccess(response.data) as Partial<TourStatePayload> | undefined;
  return {
    version: data?.version || 1,
    dismissed: Boolean(data?.dismissed),
    completed_chapters: Array.isArray(data?.completed_chapters) ? data.completed_chapters : [],
  };
}

export async function getTourChapters(): Promise<TourChaptersBundleDto> {
  const response = await client.get('/tour/chapters');
  const data = requireApiSuccess(response.data) as Partial<TourChaptersBundleDto> | undefined;
  return {
    chapters: Array.isArray(data?.chapters) ? data.chapters : [],
    revision_counts: data?.revision_counts && typeof data.revision_counts === 'object' ? data.revision_counts : {},
  };
}

export async function createCustomTourChapter(payload: TourChapterUpsertPayload): Promise<TourChapterDto> {
  const response = await client.post('/tour/chapters', payload);
  return requireApiSuccess(response.data) as TourChapterDto;
}

export async function updateTourChapter(chapterId: string, payload: TourChapterUpsertPayload): Promise<TourChapterDto> {
  const response = await client.put(`/tour/chapters/${encodeURIComponent(chapterId)}`, payload);
  return requireApiSuccess(response.data) as TourChapterDto;
}

export async function getTourChapterRevisions(chapterId: string): Promise<TourChapterRevisionDto[]> {
  const response = await client.get(`/tour/chapters/${encodeURIComponent(chapterId)}/revisions`);
  const data = requireApiSuccess(response.data);
  return Array.isArray(data) ? (data as TourChapterRevisionDto[]) : [];
}

export async function rollbackTourChapter(chapterId: string, revisionId: number): Promise<TourChapterDto> {
  const response = await client.post(`/tour/chapters/${encodeURIComponent(chapterId)}/rollback`, {
    revision_id: revisionId,
  });
  return requireApiSuccess(response.data) as TourChapterDto;
}

export async function resetBuiltinTourChapter(chapterId: string): Promise<void> {
  const response = await client.post(`/tour/chapters/${encodeURIComponent(chapterId)}/reset-builtin`, {});
  requireApiSuccess(response.data);
}

export async function deleteCustomTourChapter(chapterId: string): Promise<void> {
  const response = await client.delete(`/tour/chapters/${encodeURIComponent(chapterId)}`);
  requireApiSuccess(response.data);
}
