import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Snackbar } from '@mui/material';
import { useLocation } from 'react-router-dom';
import { useUser } from '../../UserContext';
import { useManagedNavigate } from '../ManagementContext';
import { getGroups, getSampleInfoTypes } from '../../api/client';
import {
  deleteCustomTourChapter,
  getTourChapters,
  resetBuiltinTourChapter,
  type TourChaptersBundleDto,
} from '../../api/tour';
import { TOUR_CHAPTERS } from './chapters';
import {
  computeDefaultFlowIds,
  filterVisibleTourChapters,
  isPublicAccountUser,
  isTourAdminUser,
  mergeTourChapters,
  type MergedTourChapter,
  type TourChapter,
  type TourState,
} from './types';
import TourOverlay from './TourOverlay';
import { NextChapterDialog, TourCenterDialog, WelcomeTourDialog } from './TourDialogs';
import type { RecorderDraft } from './TourRecorder';

const LazyTourRecorder = lazy(() => import('./TourRecorder').then(m => ({ default: m.TourRecorder })));
const LazyTourRevisionDialog = lazy(() => import('./TourRecorder').then(m => ({ default: m.TourRevisionDialog })));

export interface TourRuntimeRequest {
  kind: 'welcome' | 'center' | 'chapter' | 'record';
  chapterId?: string;
  seq: number;
}

interface TourRuntimeProps {
  request: TourRuntimeRequest | null;
  tourState: TourState;
  onPersistState: (next: TourState) => Promise<void>;
  onStatsChange: (completedCount: number, visibleCount: number) => void;
  onIdle?: () => void;
}

const TourRuntime: React.FC<TourRuntimeProps> = ({
  request,
  tourState,
  onPersistState,
  onStatsChange,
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
  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({ open: false, msg: '', sev: 'success' });

  const resolvedDynamicRef = useRef<{ rd?: number; work?: number; siType?: string }>({});
  const handledSeqRef = useRef(0);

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

  const mergedChapters = useMemo(
    () => mergeTourChapters(TOUR_CHAPTERS, bundle.chapters, bundle.revision_counts),
    [bundle],
  );

  const visibleChapters = useMemo(
    () => filterVisibleTourChapters(mergedChapters, user, hasPermission, { includeDisabledForAdmin: true }),
    [mergedChapters, user, hasPermission],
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

  const resolveRoute = useCallback(async (rawRoute: string): Promise<string> => {
    const searchParams = new URLSearchParams(location.search);
    const subjectUserId = searchParams.get('subject_user_id');
    const isAnalysisPub = Boolean(user?.is_analysis_public_account);

    if (rawRoute === ':rdGroup') {
      if (!resolvedDynamicRef.current.rd) {
        try {
          const r = await getGroups({ portal: 'rd' });
          const list = Array.isArray(r.data) ? r.data : [];
          const picked = list.find(g => g.show_in_rd !== false && !g.name.includes('方法') && g.name !== '研发项目') || list[0];
          if (picked) resolvedDynamicRef.current.rd = picked.id;
        } catch {}
      }
      return resolvedDynamicRef.current.rd ? `/sample/${resolvedDynamicRef.current.rd}` : '/sample';
    }

    if (rawRoute === ':workGroup') {
      if (isAnalysisPub && !subjectUserId) {
        return '/workload';
      }
      if (!resolvedDynamicRef.current.work) {
        try {
          const r = await getGroups({ portal: 'work' });
          const list = Array.isArray(r.data) ? r.data : [];
          const picked = list.find(g => g.show_in_work !== false && !g.name.includes('方法') && g.name !== '研发项目') || list[0];
          if (picked) resolvedDynamicRef.current.work = picked.id;
        } catch {}
      }
      if (!resolvedDynamicRef.current.work) return '/workload';
      return subjectUserId
        ? `/entry/${resolvedDynamicRef.current.work}?subject_user_id=${encodeURIComponent(subjectUserId)}`
        : `/entry/${resolvedDynamicRef.current.work}`;
    }

    if (rawRoute === ':sampleInfoEntry') {
      if (isAnalysisPub && !subjectUserId) {
        return '/sample-info';
      }
      if (!resolvedDynamicRef.current.siType) {
        try {
          const r = await getSampleInfoTypes();
          const list = Array.isArray(r.data) ? r.data : [];
          const picked = list.find(t => t.is_active !== 0) || list[0];
          if (picked) resolvedDynamicRef.current.siType = picked.type_key;
        } catch {}
      }
      const params = new URLSearchParams();
      if (resolvedDynamicRef.current.siType) params.set('type', resolvedDynamicRef.current.siType);
      if (subjectUserId) params.set('subject_user_id', subjectUserId);
      const qs = params.toString();
      return qs ? `/sample-info/entry?${qs}` : '/sample-info/entry';
    }

    return rawRoute;
  }, [location.search, user?.is_analysis_public_account]);

  const goToStep = useCallback(async (chapter: TourChapter, index: number, isPreview = false) => {
    const step = chapter.steps[index];
    if (!step) return;
    const targetRoute = await resolveRoute(step.route);
    const currentFull = `${location.pathname}${location.search || ''}`;
    if (currentFull !== targetRoute && location.pathname !== targetRoute) {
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
      if (!isPublic && !tourState.dismissed && location.pathname !== '/login') {
        setWelcomeOpen(true);
      }
    } else if (request.kind === 'center') {
      setWelcomeOpen(false);
      setCenterOpen(true);
    } else if (request.kind === 'chapter' && request.chapterId) {
      startChapter(request.chapterId, false);
    } else if (request.kind === 'record') {
      void openRecorderCreate();
    }
  }, [request, chaptersLoaded, isPublic, tourState.dismissed, location.pathname, startChapter, openRecorderCreate]);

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
      setSnack({ open: true, msg: `已删除自定义向导「${chapter.title}」（已自动备份）`, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '删除向导失败', sev: 'error' });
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
              void loadChapters().then(() => setCenterOpen(true));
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
              void loadChapters();
            }}
            onClose={() => setRevisionChapter(null)}
          />
        </Suspense>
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
