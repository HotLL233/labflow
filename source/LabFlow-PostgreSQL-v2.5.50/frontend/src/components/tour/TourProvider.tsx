import React, { Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useUser } from '../../UserContext';
import { getTourState, saveTourState } from '../../api/tour';
import { isPublicAccountUser, isTourAdminUser, type TourState } from './types';
import type { TourRuntimeRequest } from './TourRuntime';

const LazyTourRuntime = lazy(() => import('./TourRuntime'));

interface TourContextValue {
  openCenter: () => void;
  startChapter: (chapterId: string) => void;
  startRecording: () => void;
  isPublicAccount: boolean;
  isTourAdmin: boolean;
  completedCount: number;
  visibleCount: number;
}

const TourContext = createContext<TourContextValue>({
  openCenter: () => {},
  startChapter: () => {},
  startRecording: () => {},
  isPublicAccount: false,
  isTourAdmin: false,
  completedCount: 0,
  visibleCount: 0,
});

export const TourProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { user, isLoggedIn } = useUser();
  const location = useLocation();

  const [tourState, setTourState] = useState<TourState>({ version: 1, dismissed: false, completed_chapters: [] });
  const [runtimeMounted, setRuntimeMounted] = useState(false);
  const [request, setRequest] = useState<TourRuntimeRequest | null>(null);
  const [counts, setCounts] = useState({ completed: 0, visible: 0 });

  const loadedUserIdRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const isPublic = isPublicAccountUser(user);
  const isAdmin = isTourAdminUser(user);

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
      setRuntimeMounted(false);
      setRequest(null);
      setCounts({ completed: 0, visible: 0 });
      return;
    }
    if (loadedUserIdRef.current === user.id) return;
    loadedUserIdRef.current = user.id;

    let cancelled = false;
    getTourState()
      .then(serverState => {
        if (cancelled) return;
        setTourState(serverState);
        // Personal accounts auto-popup once across devices; public accounts NEVER auto-popup.
        if (!isPublic && !serverState.dismissed && location.pathname !== '/login') {
          triggerRuntime('welcome');
        }
      })
      .catch(() => {
        // Silent fallback: don't block normal business usage.
      });
    return () => { cancelled = true; };
  }, [isLoggedIn, user, isPublic, location.pathname, triggerRuntime]);

  const handleStatsChange = useCallback((completed: number, visible: number) => {
    setCounts(prev => (prev.completed === completed && prev.visible === visible ? prev : { completed, visible }));
  }, []);

  const value = useMemo<TourContextValue>(() => ({
    openCenter: () => triggerRuntime('center'),
    startChapter: (chapterId: string) => triggerRuntime('chapter', chapterId),
    startRecording: () => triggerRuntime('record'),
    isPublicAccount: isPublic,
    isTourAdmin: isAdmin,
    completedCount: counts.completed,
    visibleCount: counts.visible,
  }), [triggerRuntime, isPublic, isAdmin, counts.completed, counts.visible]);

  return (
    <TourContext.Provider value={value}>
      {children}
      {isLoggedIn && runtimeMounted && (
        <Suspense fallback={null}>
          <LazyTourRuntime
            request={request}
            tourState={tourState}
            onPersistState={persistState}
            onStatsChange={handleStatsChange}
          />
        </Suspense>
      )}
    </TourContext.Provider>
  );
};

export const useTour = () => useContext(TourContext);
