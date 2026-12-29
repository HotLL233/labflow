import React, { Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useUser } from '../../UserContext';
import {
  DEFAULT_TOUR_POLICY,
  TOUR_POLICY_SETTING_KEY,
  getTourPolicy,
  getTourState,
  saveTourState,
  type TourGlobalPolicy,
} from '../../api/tour';
import { isPublicAccountUser, isTourAdminUser, type TourState } from './types';
import type { TourRuntimeRequest } from './TourRuntime';

const LazyTourRuntime = lazy(() => import('./TourRuntime'));

interface TourContextValue {
  openCenter: () => void;
  startChapter: (chapterId: string) => void;
  startRecording: () => void;
  editChapter: (chapterId: string) => void;
  openRevisions: (chapterId: string) => void;
  openImport: () => void;
  reloadTourChapters: () => void;
  updateLocalPolicy: (next: TourGlobalPolicy) => void;
  policy: TourGlobalPolicy;
  tourEnabled: boolean;
  activeChapterId: string | null;
  isPublicAccount: boolean;
  isTourAdmin: boolean;
  completedCount: number;
  visibleCount: number;
}

const TourContext = createContext<TourContextValue>({
  openCenter: () => {},
  startChapter: () => {},
  startRecording: () => {},
  editChapter: () => {},
  openRevisions: () => {},
  openImport: () => {},
  reloadTourChapters: () => {},
  updateLocalPolicy: () => {},
  policy: DEFAULT_TOUR_POLICY,
  tourEnabled: true,
  activeChapterId: null,
  isPublicAccount: false,
  isTourAdmin: false,
  completedCount: 0,
  visibleCount: 0,
});

export const TourProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { user, isLoggedIn } = useUser();
  const location = useLocation();

  const [tourState, setTourState] = useState<TourState>({ version: 1, dismissed: false, completed_chapters: [] });
  const [policy, setPolicy] = useState<TourGlobalPolicy>(DEFAULT_TOUR_POLICY);
  const [runtimeMounted, setRuntimeMounted] = useState(false);
  const [request, setRequest] = useState<TourRuntimeRequest | null>(null);
  const [counts, setCounts] = useState({ completed: 0, visible: 0 });
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);

  const loadedUserIdRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const isPublic = isPublicAccountUser(user);
  const isAdmin = isTourAdminUser(user);
  const tourEnabled = isAdmin || policy.global_enabled;

  const triggerRuntime = useCallback((kind: TourRuntimeRequest['kind'], chapterId?: string) => {
    seqRef.current += 1;
    setRuntimeMounted(true);
    setRequest({ kind, chapterId, seq: seqRef.current });
  }, []);

  const persistState = useCallback(async (next: TourState) => {
    setTourState(next);
    if (!user) return;
    try {
      await saveTourState(next);
    } catch {
      // Non-blocking: keep UX smooth even on transient network blip.
    }
  }, [user]);

  useEffect(() => {
    if (!isLoggedIn || !user) {
      loadedUserIdRef.current = null;
      setPolicy(DEFAULT_TOUR_POLICY);
      setRuntimeMounted(false);
      setRequest(null);
      setCounts({ completed: 0, visible: 0 });
      setActiveChapterId(null);
      return;
    }
    if (loadedUserIdRef.current === user.id) return;
    loadedUserIdRef.current = user.id;

    let cancelled = false;
    Promise.all([
      getTourState().catch(() => null),
      getTourPolicy().catch(() => DEFAULT_TOUR_POLICY),
    ])
      .then(([serverState, serverPolicy]) => {
        if (cancelled) return;
        setPolicy(serverPolicy);
        if (serverState) {
          setTourState(serverState);
          // Personal accounts auto-popup once across devices when enabled globally; public accounts NEVER auto-popup.
          if (
            serverPolicy.global_enabled
            && serverPolicy.auto_popup_enabled
            && !isPublic
            && !serverState.dismissed
            && location.pathname !== '/login'
          ) {
            triggerRuntime('welcome');
          }
        }
      })
      .catch(() => {
        // Silent fallback: don't block normal business usage.
      });
    return () => { cancelled = true; };
  }, [isLoggedIn, user, isPublic, location.pathname, triggerRuntime]);

  useEffect(() => {
    if (!isLoggedIn) return;
    const onSettingUpdated = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (key !== TOUR_POLICY_SETTING_KEY) return;
      void getTourPolicy().then(setPolicy).catch(() => {});
    };
    window.addEventListener('labflow-setting-updated', onSettingUpdated);
    return () => window.removeEventListener('labflow-setting-updated', onSettingUpdated);
  }, [isLoggedIn]);

  const handleStatsChange = useCallback((completed: number, visible: number) => {
    setCounts(prev => (prev.completed === completed && prev.visible === visible ? prev : { completed, visible }));
  }, []);

  const updateLocalPolicy = useCallback((next: TourGlobalPolicy) => {
    setPolicy(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  const value = useMemo<TourContextValue>(() => ({
    openCenter: () => { if (tourEnabled) triggerRuntime('center'); },
    startChapter: (chapterId: string) => { if (tourEnabled) triggerRuntime('chapter', chapterId); },
    startRecording: () => triggerRuntime('record'),
    editChapter: (chapterId: string) => triggerRuntime('edit', chapterId),
    openRevisions: (chapterId: string) => triggerRuntime('revisions', chapterId),
    openImport: () => triggerRuntime('import'),
    reloadTourChapters: () => { if (runtimeMounted) triggerRuntime('reload'); },
    updateLocalPolicy,
    policy,
    tourEnabled,
    activeChapterId,
    isPublicAccount: isPublic,
    isTourAdmin: isAdmin,
    completedCount: counts.completed,
    visibleCount: counts.visible,
  }), [triggerRuntime, runtimeMounted, updateLocalPolicy, policy, tourEnabled, activeChapterId, isPublic, isAdmin, counts.completed, counts.visible]);

  return (
    <TourContext.Provider value={value}>
      {children}
      {isLoggedIn && runtimeMounted && (
        <Suspense fallback={null}>
          <LazyTourRuntime
            request={request}
            tourState={tourState}
            policy={policy}
            onPersistState={persistState}
            onStatsChange={handleStatsChange}
            onActiveChapterChange={setActiveChapterId}
          />
        </Suspense>
      )}
    </TourContext.Provider>
  );
};

export const useTour = () => useContext(TourContext);
