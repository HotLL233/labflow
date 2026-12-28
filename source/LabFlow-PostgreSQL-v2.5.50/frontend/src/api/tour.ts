import { client, requireApiSuccess } from './http';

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
