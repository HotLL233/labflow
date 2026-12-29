import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Snackbar } from '@mui/material';
import { useLocation } from 'react-router-dom';
import { useUser } from '../../UserContext';
import { useManagedNavigate } from '../ManagementContext';
import { getAnalysisPublicAccountScope, getCurrentRoleDataScopes, getGroups, getSampleInfoTypes } from '../../api/client';
import {
  createCustomTourChapter,
  deleteCustomTourChapter,
  getTourChapters,
  resetBuiltinTourChapter,
  updateTourChapter,
  type TourChaptersBundleDto,
  type TourGlobalPolicy,
} from '../../api/tour';
import { TOUR_CHAPTERS } from './chapters';
import {
  chapterToSnapshotDto,
  computeDefaultFlowIds,
  filterVisibleTourChapters,
  isPublicAccountUser,
  isTourAdminUser,
  mergeTourChapters,
  stepToStepDto,
  type MergedTourChapter,
  type TourChapter,
  type TourState,
} from './types';
import {
  buildExportBundle,
  chapterToExportSnapshot,
  downloadTourJson,
  parseImportedTourJson,
  sanitizeFilenamePart,
  type ImportedTourChapter,
} from './tourTransfer';
import TourOverlay from './TourOverlay';
import { ImportTourDialog, NextChapterDialog, TourCenterDialog, WelcomeTourDialog } from './TourDialogs';
import type { RecorderDraft } from './TourRecorder';

const LazyTourRecorder = lazy(() => import('./TourRecorder').then(m => ({ default: m.TourRecorder })));
const LazyTourRevisionDialog = lazy(() => import('./TourRecorder').then(m => ({ default: m.TourRevisionDialog })));

export interface TourRuntimeRequest {
  kind: 'welcome' | 'center' | 'chapter' | 'record' | 'edit' | 'revisions' | 'import' | 'reload';
  chapterId?: string;
  seq: number;
}

interface TourRuntimeProps {
  request: TourRuntimeRequest | null;
  tourState: TourState;
  policy: TourGlobalPolicy;
  onPersistState: (next: TourState) => Promise<void>;
  onStatsChange: (completedCount: number, visibleCount: number) => void;
  onActiveChapterChange?: (chapterId: string | null) => void;
  onIdle?: () => void;
}

const TourRuntime: React.FC<TourRuntimeProps> = ({
  request,
  tourState,
  policy,
  onPersistState,
  onStatsChange,
  onActiveChapterChange,
}) => {
  const { user, hasPermission } = useUser();
  const managedNavigate = useManagedNavigate();
  const location = useLocation();

  const [bundle, setBundle] = useState<TourChaptersBundleDto>({ chapters: [], revision_counts: {} });
  const [chaptersLoaded, setChaptersLoaded] = useState(false);

  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [centerOpen, setCenterOpen] = useState(false);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [previewChapter, setPreviewChapter] = useState<TourChapter | null>(null);
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [isAutoFlow, setIsAutoFlow] = useState(false);
  const [nextPrompt, setNextPrompt] = useState<{ doneTitle: string; nextChapter: MergedTourChapter | null } | null>(null);

  const [recorderDraft, setRecorderDraft] = useState<RecorderDraft | null>(null);
  const [revisionChapter, setRevisionChapter] = useState<MergedTourChapter | null>(null);
  const [importItems, setImportItems] = useState<ImportedTourChapter[] | null>(null);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({ open: false, msg: '', sev: 'success' });

  const resolvedDynamicRef = useRef<{ rd?: number; work?: number; siType?: string; analysisSubjectId?: number }>({});
  const handledSeqRef = useRef(0);
  const navSeqRef = useRef(0);

  const isPublic = isPublicAccountUser(user);
  const isAdmin = isTourAdminUser(user);

  const loadChapters = useCallback(async () => {
    try {
      const next = await getTourChapters();
      setBundle(next);
    } catch {
      // Fall back smoothly to factory built-in chapters
    } finally {
      setChaptersLoaded(true);
    }
  }, []);

  useEffect(() => {
    resolvedDynamicRef.current = {};
    void loadChapters();
  }, [user?.id, loadChapters]);

  const notifyChaptersChanged = useCallback(() => {
    window.dispatchEvent(new CustomEvent('labflow:tour-chapters-changed'));
  }, []);

  const mergedChapters = useMemo(
    () => mergeTourChapters(TOUR_CHAPTERS, bundle.chapters, bundle.revision_counts, policy),
    [bundle, policy],
  );

  const visibleChapters = useMemo(
    () => filterVisibleTourChapters(mergedChapters, user, hasPermission, {
      includeDisabledForAdmin: true,
      globalEnabled: policy.global_enabled,
    }),
    [mergedChapters, user, hasPermission, policy.global_enabled],
  );

  const defaultFlowIds = useMemo(
    () => computeDefaultFlowIds(visibleChapters, user),
    [visibleChapters, user],
  );

  const completedSet = useMemo(() => new Set(tourState.completed_chapters), [tourState.completed_chapters]);

  useEffect(() => {
    const enabled = visibleChapters.filter(c => c.isEnabled);
    const done = enabled.filter(c => completedSet.has(c.id)).length;
    onStatsChange(done, enabled.length);
  }, [visibleChapters, completedSet, onStatsChange]);

  useEffect(() => {
    const liveChapter = previewChapter?.id || activeChapterId || recorderDraft?.chapterId || null;
    onActiveChapterChange?.(liveChapter);
  }, [previewChapter?.id, activeChapterId, recorderDraft?.chapterId, onActiveChapterChange]);

  useEffect(() => () => {
    onActiveChapterChange?.(null);
  }, [onActiveChapterChange]);

  const ensureAnalysisSubjectId = useCallback(async (existing: string | null): Promise<string | null> => {
    if (existing) return existing;
    if (!user?.is_analysis_public_account) return null;
    if (!resolvedDynamicRef.current.analysisSubjectId) {
      try {
        const resp = await getAnalysisPublicAccountScope();
        const first = resp.code === 0 ? resp.data?.accounts?.[0] : undefined;
        if (first?.id) resolvedDynamicRef.current.analysisSubjectId = first.id;
      } catch {}
    }
    return resolvedDynamicRef.current.analysisSubjectId ? String(resolvedDynamicRef.current.analysisSubjectId) : null;
  }, [user?.is_analysis_public_account]);

  const pickPreferredGroup = useCallback((list: { id: number; name: string; division_id?: number | null; show_in_rd?: boolean; show_in_work?: boolean }[], portal: 'rd' | 'work') => {
    const visible = list.filter(g => (portal === 'rd' ? g.show_in_rd !== false : g.show_in_work !== false) && !g.name.includes('方法') && g.name !== '研发项目');
    const pool = visible.length > 0 ? visible : list;
    if (user?.group_id) {
      const own = pool.find(g => g.id === user.group_id);
      if (own) return own;
    }
    if (Array.isArray(user?.group_ids) && user.group_ids.length > 0) {
      const ownSet = new Set(user.group_ids);
      const match = pool.find(g => ownSet.has(g.id));
      if (match) return match;
    }
    const prefDivId = user?.primary_division_id || user?.division_id;
    if (prefDivId) {
      const divMatch = pool.find(g => g.division_id === prefDivId);
      if (divMatch) return divMatch;
    }
    return pool[0];
  }, [user?.group_id, user?.group_ids, user?.primary_division_id, user?.division_id]);

  const resolveRoute = useCallback(async (rawRoute: string, step?: { selector?: string }): Promise<string> => {
    const searchParams = new URLSearchParams(location.search);
    const urlSubjectId = searchParams.get('subject_user_id');
    const isAnalysisPub = Boolean(user?.is_analysis_public_account);
    const isPickerStep = step?.selector === '[data-tour="analysis-picker"]';

    // On the explicit public-account picker step itself, land on the clean picker page so user can pick
    if (isAnalysisPub && isPickerStep) {
      return rawRoute;
    }

    if (rawRoute === ':rdGroup') {
      if (!resolvedDynamicRef.current.rd) {
        try {
          const r = await getGroups({ portal: 'rd' });
          const list = Array.isArray(r.data) ? r.data : [];
          const picked = pickPreferredGroup(list, 'rd');
          if (picked) resolvedDynamicRef.current.rd = picked.id;
        } catch {}
      }
      return resolvedDynamicRef.current.rd ? `/sample/${resolvedDynamicRef.current.rd}` : '/sample';
    }

    if (rawRoute === ':workGroup') {
      const subjectUserId = isAnalysisPub ? await ensureAnalysisSubjectId(urlSubjectId) : urlSubjectId;
      if (isAnalysisPub && !subjectUserId) {
        return '/workload';
      }
      if (!resolvedDynamicRef.current.work) {
        try {
          const r = await getGroups({ portal: 'work' });
          const list = Array.isArray(r.data) ? r.data : [];
          const picked = pickPreferredGroup(list, 'work');
          if (picked) resolvedDynamicRef.current.work = picked.id;
        } catch {}
      }
      if (!resolvedDynamicRef.current.work) {
        return subjectUserId ? `/workload?subject_user_id=${encodeURIComponent(subjectUserId)}` : '/workload';
      }
      return subjectUserId
        ? `/entry/${resolvedDynamicRef.current.work}?subject_user_id=${encodeURIComponent(subjectUserId)}`
        : `/entry/${resolvedDynamicRef.current.work}`;
    }

    if (rawRoute === ':sampleInfoEntry') {
      const subjectUserId = isAnalysisPub ? await ensureAnalysisSubjectId(urlSubjectId) : urlSubjectId;
      if (isAnalysisPub && !subjectUserId) {
        return '/sample-info';
      }
      if (!resolvedDynamicRef.current.siType) {
        try {
          const [typesResp, scopesResp] = await Promise.all([
            getSampleInfoTypes(),
            getCurrentRoleDataScopes().catch(() => null),
          ]);
          const list = Array.isArray(typesResp.data) ? typesResp.data : [];
          const scoped = scopesResp && scopesResp.code === 0 && scopesResp.data?.has_sample_info_type_scope
            ? list.filter(t => scopesResp.data!.sample_info_type_keys.includes(t.type_key))
            : list;
          const picked = scoped.find(t => t.is_active !== 0) || scoped[0];
          if (picked) resolvedDynamicRef.current.siType = picked.type_key;
        } catch {}
      }
      if (!resolvedDynamicRef.current.siType) {
        return subjectUserId ? `/sample-info?subject_user_id=${encodeURIComponent(subjectUserId)}` : '/sample-info';
      }
      const params = new URLSearchParams();
      params.set('type', resolvedDynamicRef.current.siType);
      if (subjectUserId) params.set('subject_user_id', subjectUserId);
      return `/sample-info/entry?${params.toString()}`;
    }

    if (isAnalysisPub && ['/workload', '/sample-info', '/stats', '/stats/workload', '/sample-info/stats', '/sample-records', '/auxiliary'].includes(rawRoute)) {
      const subjectUserId = await ensureAnalysisSubjectId(urlSubjectId);
      if (subjectUserId) {
        return `${rawRoute}?subject_user_id=${encodeURIComponent(subjectUserId)}`;
      }
    }
    return rawRoute;
  }, [location.search, user?.is_analysis_public_account, ensureAnalysisSubjectId, pickPreferredGroup]);

  const goToStep = useCallback(async (chapter: TourChapter, index: number, isPreview = false) => {
    const step = chapter.steps[index];
    if (!step) return;
    const seq = ++navSeqRef.current;
    const targetRoute = await resolveRoute(step.route, step);
    if (seq !== navSeqRef.current) return;
    const currentFull = `${location.pathname}${location.search || ''}`;
    if (currentFull !== targetRoute) {
      managedNavigate(targetRoute);
    }
    if (isPreview) {
      setPreviewChapter(chapter);
      setActiveChapterId(null);
    } else {
      setPreviewChapter(null);
      setActiveChapterId(chapter.id);
    }
    setActiveStepIdx(index);
  }, [resolveRoute, location.pathname, location.search, managedNavigate]);

  const startChapter = useCallback((chapterId: string, autoFlow = false) => {
    const chapter = visibleChapters.find(c => c.id === chapterId && c.isEnabled);
    if (!chapter) return;
    setWelcomeOpen(false);
    setCenterOpen(false);
    setNextPrompt(null);
    setPreviewChapter(null);
    setIsAutoFlow(autoFlow);
    void goToStep(chapter, 0, false);
  }, [visibleChapters, goToStep]);

  const openRecorderCreate = useCallback(async () => {
    if (!isAdmin) return;
    const mod = await import('./TourRecorder');
    setWelcomeOpen(false);
    setCenterOpen(false);
    setActiveChapterId(null);
    setPreviewChapter(null);
    setRecorderDraft(mod.createEmptyDraft());
  }, [isAdmin]);

  const openRecorderEdit = useCallback(async (chapter: MergedTourChapter) => {
    if (!isAdmin) return;
    const mod = await import('./TourRecorder');
    setWelcomeOpen(false);
    setCenterOpen(false);
    setActiveChapterId(null);
    setPreviewChapter(null);
    setRecorderDraft(mod.draftFromChapter(chapter));
  }, [isAdmin]);

  // Process external trigger requests from TourProvider once chapters are ready
  useEffect(() => {
    if (!request || !chaptersLoaded || request.seq === handledSeqRef.current) return;
    handledSeqRef.current = request.seq;
    if (request.kind === 'welcome') {
      if (
        policy.global_enabled
        && policy.auto_popup_enabled
        && !isPublic
        && !tourState.dismissed
        && location.pathname !== '/login'
        && defaultFlowIds.length > 0
      ) {
        setWelcomeOpen(true);
      }
    } else if (request.kind === 'center') {
      setWelcomeOpen(false);
      setCenterOpen(true);
    } else if (request.kind === 'chapter' && request.chapterId) {
      startChapter(request.chapterId, false);
    } else if (request.kind === 'record') {
      void openRecorderCreate();
    } else if (request.kind === 'edit' && request.chapterId) {
      const target = mergedChapters.find(c => c.id === request.chapterId);
      if (target) void openRecorderEdit(target);
    } else if (request.kind === 'revisions' && request.chapterId) {
      const target = mergedChapters.find(c => c.id === request.chapterId);
      if (target) setRevisionChapter(target);
    } else if (request.kind === 'import') {
      importInputRef.current?.click();
    } else if (request.kind === 'reload') {
      void loadChapters();
    }
  }, [request, chaptersLoaded, policy.global_enabled, policy.auto_popup_enabled, isPublic, tourState.dismissed, location.pathname, defaultFlowIds.length, startChapter, openRecorderCreate, openRecorderEdit, mergedChapters, loadChapters]);

  const dismissOnboarding = useCallback(() => {
    setWelcomeOpen(false);
    setActiveChapterId(null);
    setPreviewChapter(null);
    setNextPrompt(null);
    setIsAutoFlow(false);
    if (!isPublic && !tourState.dismissed) {
      void onPersistState({ ...tourState, dismissed: true });
    }
  }, [isPublic, onPersistState, tourState]);

  const exitManualOrPreview = useCallback(() => {
    if (previewChapter) {
      setPreviewChapter(null);
      return;
    }
    if (isAutoFlow) {
      dismissOnboarding();
      return;
    }
    setActiveChapterId(null);
  }, [previewChapter, isAutoFlow, dismissOnboarding]);

  const completeChapter = useCallback((chapter: MergedTourChapter) => {
    const nextCompleted = Array.from(new Set([...tourState.completed_chapters, chapter.id]));
    const nextState: TourState = {
      version: tourState.version || 1,
      dismissed: isAutoFlow ? false : tourState.dismissed,
      completed_chapters: nextCompleted,
    };
    setActiveChapterId(null);

    if (isAutoFlow) {
      const idx = defaultFlowIds.indexOf(chapter.id);
      const nextId = idx >= 0 ? defaultFlowIds[idx + 1] : undefined;
      const nextCh = nextId ? visibleChapters.find(c => c.id === nextId && c.isEnabled) || null : null;
      if (nextCh) {
        void onPersistState(nextState);
        setNextPrompt({ doneTitle: chapter.title, nextChapter: nextCh });
        return;
      }
      void onPersistState({ ...nextState, dismissed: isPublic ? nextState.dismissed : true });
      setIsAutoFlow(false);
      return;
    }
    void onPersistState(nextState);
  }, [tourState, isAutoFlow, defaultFlowIds, visibleChapters, onPersistState, isPublic]);

  const activeMergedChapter = useMemo(
    () => (activeChapterId ? visibleChapters.find(c => c.id === activeChapterId) || null : null),
    [activeChapterId, visibleChapters],
  );
  const activeOverlayChapter: TourChapter | null = previewChapter || activeMergedChapter;
  const activeStep = activeOverlayChapter ? activeOverlayChapter.steps[activeStepIdx] || null : null;

  // When an analysis public account picks a detector inside the picker step, auto-advance to the portal step
  useEffect(() => {
    if (!user?.is_analysis_public_account || !activeOverlayChapter || !activeStep) return;
    if (activeStep.selector !== '[data-tour="analysis-picker"]') return;
    const pickedId = new URLSearchParams(location.search).get('subject_user_id');
    if (pickedId && activeStepIdx < activeOverlayChapter.steps.length - 1) {
      void goToStep(activeOverlayChapter, activeStepIdx + 1, Boolean(previewChapter));
    }
  }, [user?.is_analysis_public_account, activeOverlayChapter, activeStep, activeStepIdx, location.search, goToStep, previewChapter]);

  const handleNext = useCallback(() => {
    if (!activeOverlayChapter) return;
    if (activeStepIdx < activeOverlayChapter.steps.length - 1) {
      void goToStep(activeOverlayChapter, activeStepIdx + 1, Boolean(previewChapter));
    } else if (previewChapter) {
      setPreviewChapter(null);
    } else if (activeMergedChapter) {
      completeChapter(activeMergedChapter);
    }
  }, [activeOverlayChapter, activeStepIdx, goToStep, previewChapter, activeMergedChapter, completeChapter]);

  const handlePrev = useCallback(() => {
    if (!activeOverlayChapter || activeStepIdx <= 0) return;
    void goToStep(activeOverlayChapter, activeStepIdx - 1, Boolean(previewChapter));
  }, [activeOverlayChapter, activeStepIdx, goToStep, previewChapter]);

  const handleResetBuiltin = async (chapter: MergedTourChapter) => {
    if (!window.confirm(`确定将系统内置向导「${chapter.title}」恢复为系统初始默认内容吗？\n\n当前修改版会自动备份至历史版本，随时可恢复。`)) {
      return;
    }
    try {
      await resetBuiltinTourChapter(chapter.id);
      await loadChapters();
      notifyChaptersChanged();
      setSnack({ open: true, msg: `已恢复「${chapter.title}」为系统默认版（原修改版已自动备份）`, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '恢复系统默认失败', sev: 'error' });
    }
  };

  const handleDeleteCustom = async (chapter: MergedTourChapter) => {
    if (!window.confirm(`确定删除自定义向导「${chapter.title}」吗？\n\n删除前会自动保留历史备份记录。`)) {
      return;
    }
    try {
      await deleteCustomTourChapter(chapter.id);
      await loadChapters();
      notifyChaptersChanged();
      setSnack({ open: true, msg: `已删除自定义向导「${chapter.title}」（已自动备份）`, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '删除向导失败', sev: 'error' });
    }
  };

  const handleExportChapter = (chapter: MergedTourChapter) => {
    const snap = chapterToExportSnapshot(chapter);
    downloadTourJson(`labflow-tour-${sanitizeFilenamePart(snap.title)}.json`, buildExportBundle([snap]));
    setSnack({ open: true, msg: `已导出「${snap.title}」（${snap.steps.length} 步）`, sev: 'success' });
  };

  const handleExportAll = () => {
    const snaps = mergedChapters.map(chapterToExportSnapshot);
    downloadTourJson(`labflow-tours-all-${new Date().toISOString().slice(0, 10)}.json`, buildExportBundle(snaps));
    setSnack({ open: true, msg: `已导出全部 ${snaps.length} 章向导 JSON`, sev: 'success' });
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseImportedTourJson(text);
      setCenterOpen(false);
      setImportItems(parsed);
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '导入文件解析失败', sev: 'error' });
    }
  };

  const handleImportEditOne = async (item: ImportedTourChapter, overwriteExisting: boolean) => {
    if (!isAdmin) return;
    const mod = await import('./TourRecorder');
    const existing = overwriteExisting && item.chapterId
      ? mergedChapters.find(ch => ch.id === item.chapterId) || null
      : null;
    setImportItems(null);
    setCenterOpen(false);
    setActiveChapterId(null);
    setPreviewChapter(null);
    setRecorderDraft(mod.draftFromImported(item, existing));
  };

  const handleImportSaveSelected = async (rows: { item: ImportedTourChapter; overwriteExisting: boolean }[]) => {
    if (!isAdmin || rows.length === 0) return;
    setImporting(true);
    let updated = 0;
    let created = 0;
    const failed: string[] = [];
    try {
      for (const { item, overwriteExisting } of rows) {
        const existing = overwriteExisting && item.chapterId
          ? mergedChapters.find(ch => ch.id === item.chapterId) || null
          : null;
        try {
          if (existing) {
            await updateTourChapter(existing.id, {
              chapter_id: existing.id,
              is_builtin: existing.isBuiltin,
              title: item.title,
              tag: item.tag || existing.tag,
              description: item.desc,
              require_perms: item.requirePerms,
              steps: item.steps.map(stepToStepDto),
              include_in_auto_flow: item.includeInAutoFlow,
              is_enabled: item.isEnabled,
              sort_order: item.sortOrder ?? existing.sortOrder,
              change_note: '从 JSON 导入更新',
              baseline_snapshot: existing.isBuiltin && existing.factoryChapter
                ? chapterToSnapshotDto(existing.factoryChapter, true)
                : undefined,
            });
            updated += 1;
          } else {
            await createCustomTourChapter({
              is_builtin: false,
              title: item.title,
              tag: item.tag || '导入向导',
              description: item.desc,
              require_perms: item.requirePerms,
              steps: item.steps.map(stepToStepDto),
              include_in_auto_flow: item.includeInAutoFlow,
              is_enabled: item.isEnabled,
              sort_order: item.sortOrder ?? 200,
              change_note: '从 JSON 导入',
            });
            created += 1;
          }
        } catch (e: any) {
          failed.push(`${item.title}（${e?.message || '失败'}）`);
        }
      }
      await loadChapters();
      notifyChaptersChanged();
      setImportItems(null);
      setCenterOpen(true);
      if (failed.length === 0) {
        setSnack({
          open: true,
          msg: `导入完成：更新 ${updated} 章，新增 ${created} 章（原版本已自动备份）`,
          sev: 'success',
        });
      } else {
        setSnack({
          open: true,
          msg: `部分完成：更新 ${updated} 章，新增 ${created} 章；失败 ${failed.length} 章：${failed.join('、')}`,
          sev: 'error',
        });
      }
    } finally {
      setImporting(false);
    }
  };

  const overlayMode: 'onboarding' | 'manual' | 'preview' = previewChapter
    ? 'preview'
    : isAutoFlow
      ? 'onboarding'
      : 'manual';

  const overlayBadge = previewChapter
    ? '草稿试播'
    : activeMergedChapter && !activeMergedChapter.isBuiltin
      ? '自定义向导'
      : activeMergedChapter?.customized
        ? `已定制 v${activeMergedChapter.revisionNo}`
        : undefined;

  return (
    <>
      {welcomeOpen && (
        <WelcomeTourDialog
          open={welcomeOpen}
          userName={user?.username || ''}
          chapters={visibleChapters}
          defaultIds={defaultFlowIds}
          onStart={() => {
            const firstId = defaultFlowIds[0] || visibleChapters.find(c => c.isEnabled)?.id;
            if (firstId) startChapter(firstId, true);
            else dismissOnboarding();
          }}
          onSkip={dismissOnboarding}
        />
      )}

      {centerOpen && (
        <TourCenterDialog
          open={centerOpen}
          chapters={visibleChapters}
          completedIds={completedSet}
          isPublic={isPublic}
          isAdmin={isAdmin}
          onSelectChapter={id => startChapter(id, false)}
          onCreateCustom={() => void openRecorderCreate()}
          onOpenManage={() => { setCenterOpen(false); managedNavigate('/manage/tours'); }}
          onImportClick={() => importInputRef.current?.click()}
          onExportAll={handleExportAll}
          onExportChapter={handleExportChapter}
          onEditChapter={ch => void openRecorderEdit(ch)}
          onOpenRevisions={ch => setRevisionChapter(ch)}
          onResetBuiltin={ch => void handleResetBuiltin(ch)}
          onDeleteCustom={ch => void handleDeleteCustom(ch)}
          onClose={() => setCenterOpen(false)}
        />
      )}

      {Boolean(nextPrompt) && (
        <NextChapterDialog
          open={Boolean(nextPrompt)}
          doneTitle={nextPrompt?.doneTitle || ''}
          nextChapter={nextPrompt?.nextChapter || null}
          onContinue={() => {
            if (nextPrompt?.nextChapter) startChapter(nextPrompt.nextChapter.id, true);
          }}
          onFinish={dismissOnboarding}
        />
      )}

      {activeOverlayChapter && activeStep && (
        <TourOverlay
          chapter={activeOverlayChapter}
          step={activeStep}
          stepIndex={activeStepIdx}
          totalSteps={activeOverlayChapter.steps.length}
          mode={overlayMode}
          badgeText={overlayBadge}
          onPrev={handlePrev}
          onNext={handleNext}
          onSkip={exitManualOrPreview}
          onBackToCenter={overlayMode === 'manual' ? () => { setActiveChapterId(null); setCenterOpen(true); } : undefined}
        />
      )}

      {isAdmin && recorderDraft && (
        <Suspense fallback={null}>
          <LazyTourRecorder
            draft={recorderDraft}
            previewing={Boolean(previewChapter)}
            resolveRoute={resolveRoute}
            onNavigate={managedNavigate}
            onChangeDraft={setRecorderDraft}
            onStartPreview={ch => void goToStep(ch, 0, true)}
            onSaved={msg => {
              setRecorderDraft(null);
              setPreviewChapter(null);
              setSnack({ open: true, msg, sev: 'success' });
              void loadChapters().then(() => {
                notifyChaptersChanged();
                if (!location.pathname.startsWith('/manage/tours')) setCenterOpen(true);
              });
            }}
            onCancel={() => {
              setRecorderDraft(null);
              setPreviewChapter(null);
            }}
          />
        </Suspense>
      )}

      {isAdmin && revisionChapter && (
        <Suspense fallback={null}>
          <LazyTourRevisionDialog
            chapter={revisionChapter}
            onRolledBack={msg => {
              setRevisionChapter(null);
              setSnack({ open: true, msg, sev: 'success' });
              void loadChapters().then(notifyChaptersChanged);
            }}
            onClose={() => setRevisionChapter(null)}
          />
        </Suspense>
      )}

      {isAdmin && (
        <input
          ref={importInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={e => void handleImportFileChange(e)}
        />
      )}

      {isAdmin && importItems && (
        <ImportTourDialog
          open={Boolean(importItems)}
          items={importItems}
          existingChapters={mergedChapters}
          busy={importing}
          onEditOne={(item, overwrite) => void handleImportEditOne(item, overwrite)}
          onSaveSelected={rows => void handleImportSaveSelected(rows)}
          onClose={() => { setImportItems(null); setCenterOpen(true); }}
        />
      )}

      <Snackbar
        open={snack.open}
        autoHideDuration={4000}
        onClose={() => setSnack(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert severity={snack.sev} onClose={() => setSnack(s => ({ ...s, open: false }))}>
          {snack.msg}
        </Alert>
      </Snackbar>
    </>
  );
};

export default TourRuntime;
