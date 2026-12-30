import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, Chip, IconButton, LinearProgress, Paper, Portal, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { TourChapter, TourStep } from './types';
import { getSafeViewport, resolveTourTarget, scrollTargetIntoSafeView } from './tourTarget';

interface RectBox {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

interface TourOverlayProps {
  chapter: TourChapter;
  step: TourStep;
  stepIndex: number;
  totalSteps: number;
  mode: 'onboarding' | 'manual' | 'preview';
  badgeText?: string;
  onPrev: () => void;
  onNext: () => void;
  onSkip: () => void;
  onBackToCenter?: () => void;
}

const TourOverlay: React.FC<TourOverlayProps> = ({
  chapter,
  step,
  stepIndex,
  totalSteps,
  mode,
  badgeText,
  onPrev,
  onNext,
  onSkip,
  onBackToCenter,
}) => {
  const [rect, setRect] = useState<RectBox | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);
  const [responsiveNote, setResponsiveNote] = useState<string>('');
  const [headerHeight, setHeaderHeight] = useState<number>(0);
  const [viewport, setViewport] = useState(() => getSafeViewport());
  const [collapsed, setCollapsed] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const targetElRef = useRef<HTMLElement | null>(null);
  const [cardSize, setCardSize] = useState({ width: 392, height: 240 });

  useEffect(() => {
    setCollapsed(false);
  }, [step.id, stepIndex]);

  const measure = useCallback((shouldScroll: boolean) => {
    const vp = getSafeViewport();
    setViewport(prev => (prev.width === vp.width && prev.height === vp.height ? prev : vp));

    const headerEl = document.querySelector('header.MuiAppBar-root') as HTMLElement | null;
    const headerH = headerEl ? Math.max(0, Math.ceil(headerEl.getBoundingClientRect().bottom)) : 0;
    setHeaderHeight(prev => (prev === headerH ? prev : headerH));

    if (!step.selector && !step.hint) {
      targetElRef.current = null;
      setRect(null);
      setResponsiveNote('');
      setFallbackMode(true);
      return true;
    }

    const resolved = resolveTourTarget(step);
    const el = resolved.element;
    if (!el) return false;

    targetElRef.current = el;
    setResponsiveNote(resolved.responsiveNote || '');

    if (shouldScroll) {
      const isNarrowVp = vp.width < 640;
      const bottomReserve = isNarrowVp ? Math.min(280, Math.round(vp.height * 0.44)) : 260;
      scrollTargetIntoSafeView(el, { headerHeight: headerH, bottomReserve });
    }

    const r = el.getBoundingClientRect();
    const pad = 6;
    const inHeader = Boolean(el.closest('header.MuiAppBar-root'));
    const minTop = inHeader ? 0 : headerH;
    const clampedTop = Math.max(minTop, r.top - pad);
    const clampedBottom = Math.min(vp.height, Math.max(clampedTop + 4, r.bottom + pad));
    const clampedLeft = Math.max(0, r.left - pad);
    const clampedRight = Math.min(vp.width, Math.max(clampedLeft + 4, r.right + pad));

    setRect({
      top: clampedTop,
      left: clampedLeft,
      right: clampedRight,
      bottom: clampedBottom,
    });
    setFallbackMode(false);
    return true;
  }, [step]);

  useEffect(() => {
    setRect(null);
    setFallbackMode(false);
    setResponsiveNote('');
    targetElRef.current = null;
    let stopped = false;
    const startedAt = Date.now();
    let timer = 0;
    let resizeObserver: ResizeObserver | null = null;

    const attachObserver = () => {
      if (typeof ResizeObserver === 'undefined') return;
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(() => {
        if (!stopped) measure(false);
      });
      if (targetElRef.current) resizeObserver.observe(targetElRef.current);
      if (document.body) resizeObserver.observe(document.body);
    };

    const attempt = (first: boolean) => {
      if (stopped) return;
      if (measure(first)) {
        attachObserver();
        return;
      }
      if (Date.now() - startedAt > 2800) {
        setFallbackMode(true);
        return;
      }
      timer = window.setTimeout(() => attempt(true), 120);
    };
    attempt(true);

    const onUpdate = () => measure(false);
    window.addEventListener('resize', onUpdate);
    window.addEventListener('orientationchange', onUpdate);
    window.addEventListener('scroll', onUpdate, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', onUpdate);
    vv?.addEventListener('scroll', onUpdate);

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onUpdate);
      window.removeEventListener('orientationchange', onUpdate);
      window.removeEventListener('scroll', onUpdate, true);
      vv?.removeEventListener('resize', onUpdate);
      vv?.removeEventListener('scroll', onUpdate);
    };
  }, [step, measure]);

  useLayoutEffect(() => {
    if (cardRef.current) {
      const b = cardRef.current.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) setCardSize({ width: b.width, height: b.height });
    }
  }, [step, rect, fallbackMode, responsiveNote, collapsed, viewport]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (event.target as HTMLElement | null)?.isContentEditable;
      if (event.key === 'Escape') {
        event.preventDefault();
        onSkip();
      } else if (event.key === 'ArrowRight' && !inInput) {
        event.preventDefault();
        onNext();
      } else if (event.key === 'ArrowLeft' && !inInput && stepIndex > 0) {
        event.preventDefault();
        onPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSkip, onNext, onPrev, stepIndex]);

  const vw = viewport.width;
  const vh = viewport.height;
  const isNarrow = vw < 640;
  const isShortViewport = vh < 520;
  const progress = Math.round(((stepIndex + 1) / Math.max(1, totalSteps)) * 100);

  let cardStyle: React.CSSProperties;
  if (!rect) {
    cardStyle = { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
  } else if (isNarrow || isShortViewport) {
    // On phones or compact landscape screens, pin cleanly to bottom or below AppBar away from target
    const targetCenterY = (rect.top + rect.bottom) / 2;
    const pinTop = targetCenterY > vh * 0.52 && rect.top > Math.max(headerHeight + 130, vh * 0.36);
    cardStyle = pinTop
      ? { top: `calc(${Math.max(headerHeight + 8, 12)}px + env(safe-area-inset-top, 0px))`, left: 12 }
      : { bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', left: 12 };
  } else {
    const margin = 12;
    const topFloor = rect.top < headerHeight ? margin : Math.max(margin, headerHeight + 8);
    const cw = Math.min(cardSize.width || 392, vw - margin * 2);
    const ch = Math.min(cardSize.height || 260, vh - topFloor - margin);
    const overlapArea = (top: number, left: number) => {
      const ox = Math.max(0, Math.min(left + cw, rect.right) - Math.max(left, rect.left));
      const oy = Math.max(0, Math.min(top + ch, rect.bottom) - Math.max(top, rect.top));
      return ox * oy;
    };
    const clampLeft = (x: number) => Math.min(Math.max(margin, x), Math.max(margin, vw - cw - margin));
    const clampTop = (y: number) => Math.min(Math.max(topFloor, y), Math.max(topFloor, vh - ch - margin));
    const candidates = [
      // Below target
      { top: rect.bottom + margin, left: clampLeft(rect.left) },
      // Above target
      { top: rect.top - ch - margin, left: clampLeft(rect.left) },
      // Right of target
      { top: clampTop(rect.top), left: rect.right + margin },
      // Left of target
      { top: clampTop(rect.top), left: rect.left - cw - margin },
      // Fallback corners (clamped) when target fills most of the viewport
      { top: clampTop(vh - ch - margin), left: clampLeft(vw - cw - margin) },
      { top: clampTop(topFloor), left: clampLeft(vw - cw - margin) },
      { top: clampTop(vh - ch - margin), left: margin },
    ].map(pos => ({
      top: clampTop(pos.top),
      left: clampLeft(pos.left),
      fitsRaw: pos.top >= topFloor && pos.top + ch <= vh - margin && pos.left >= margin && pos.left + cw <= vw - margin,
    }));

    const zeroOverlap = candidates.find(c => c.fitsRaw && overlapArea(c.top, c.left) === 0)
      || candidates.find(c => overlapArea(c.top, c.left) === 0);
    const chosen = zeroOverlap || candidates.reduce((best, cur) =>
      overlapArea(cur.top, cur.left) < overlapArea(best.top, best.left) ? cur : best,
    );
    cardStyle = { top: chosen.top, left: chosen.left };
  }

  // zIndex 1220/1221/1250 sits ABOVE AppBar(1100) & permanent Drawer(1200),
  // yet BELOW MUI Popover/Select/Autocomplete/Dialog(1300) and Snackbar(1400),
  // so dropdowns inside interactive spotlight cutouts remain 100% clickable!
  const dimSx = {
    position: 'fixed',
    bgcolor: 'rgba(15, 23, 42, 0.44)',
    zIndex: 1220,
    transition: 'all 0.16s ease',
  } as const;

  const exitLabel = mode === 'preview' ? '结束试播' : mode === 'manual' ? '退出引导' : '跳过向导';

  return (
    <Portal>
      {rect ? (
        <>
          <Box sx={{ ...dimSx, top: 0, left: 0, width: vw, height: Math.max(0, rect.top) }} />
          <Box sx={{ ...dimSx, top: rect.bottom, left: 0, width: vw, height: Math.max(0, vh - rect.bottom) }} />
          <Box sx={{ ...dimSx, top: rect.top, left: 0, width: Math.max(0, rect.left), height: Math.max(0, rect.bottom - rect.top) }} />
          <Box sx={{ ...dimSx, top: rect.top, left: rect.right, width: Math.max(0, vw - rect.right), height: Math.max(0, rect.bottom - rect.top) }} />
          <Box sx={{
            position: 'fixed',
            pointerEvents: 'none',
            zIndex: 1221,
            top: rect.top,
            left: rect.left,
            width: Math.max(0, rect.right - rect.left),
            height: Math.max(0, rect.bottom - rect.top),
            borderRadius: '6px',
            border: '2px solid #1976d2',
            boxShadow: '0 0 0 4px rgba(25, 118, 210, 0.24)',
            transition: 'all 0.16s ease',
          }} />
        </>
      ) : (
        <Box sx={{ ...dimSx, inset: 0 }} />
      )}

      <Paper
        ref={cardRef}
        elevation={12}
        data-tour-ui="overlay-card"
        sx={{
          position: 'fixed',
          zIndex: 1250,
          width: isNarrow ? 'calc(100vw - 24px)' : 'min(400px, calc(100vw - 24px))',
          maxHeight: collapsed
            ? 'auto'
            : (isNarrow || isShortViewport)
              ? 'min(48dvh, calc(100dvh - 96px))'
              : 'calc(100dvh - 24px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          p: { xs: 1.5, sm: 2 },
          borderRadius: '8px',
          border: '1px solid #1976d2',
          boxSizing: 'border-box',
          ...cardStyle,
        }}
      >
        {/* Sticky card header */}
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 0.75, flexShrink: 0 }}>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
              <Chip label={chapter.title} size="small" variant="outlined" color="primary" sx={{ maxWidth: '100%', height: 22 }} />
              {badgeText && <Chip label={badgeText} size="small" color="secondary" variant="outlined" sx={{ height: 22 }} />}
              <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                {stepIndex + 1} / {totalSteps}
              </Typography>
              {step.required && <Chip label="必填" size="small" color="error" sx={{ height: 22 }} />}
            </Box>
            <Typography variant="subtitle2" fontWeight={700} sx={{ mt: collapsed ? 0.5 : 0.75, lineHeight: 1.35 }}>
              {step.title}
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
            {(isNarrow || isShortViewport) && (
              <IconButton
                size="small"
                aria-label={collapsed ? '展开说明' : '收起说明'}
                onClick={() => setCollapsed(v => !v)}
              >
                {collapsed ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
              </IconButton>
            )}
            <IconButton size="small" aria-label={exitLabel} onClick={onSkip}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Box>
        </Box>

        {/* Scrollable body so Prev/Next stay permanently reachable on every phone height */}
        {!collapsed && (
          <Box sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, pr: 0.25, mt: 0.75 }}>
            {responsiveNote && (
              <Box sx={{ mb: 0.75, px: 1, py: 0.5, borderRadius: '4px', bgcolor: 'rgba(25, 118, 210, 0.08)', border: '1px solid rgba(25, 118, 210, 0.22)' }}>
                <Typography variant="caption" color="primary.dark" sx={{ display: 'block', lineHeight: 1.45, fontWeight: 500 }}>
                  已自动适配当前屏幕：{responsiveNote}
                </Typography>
              </Box>
            )}

            <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
              {step.body}
            </Typography>

            {(step.how || step.example || step.pitfall) && (
              <Box sx={{ mt: 1, p: 1, borderRadius: '6px', bgcolor: '#f5f7fa', border: '1px solid #e2e8f0', display: 'grid', gap: 0.5 }}>
                {step.how && <Typography variant="caption"><strong>怎么填：</strong>{step.how}</Typography>}
                {step.example && <Typography variant="caption" color="primary.main"><strong>示例：</strong>{step.example}</Typography>}
                {step.pitfall && <Typography variant="caption" color="warning.dark"><strong>注意：</strong>{step.pitfall}</Typography>}
              </Box>
            )}

            {step.interactive && rect && (
              <Typography variant="caption" color="success.main" sx={{ display: 'block', mt: 0.85, fontWeight: 600 }}>
                ✓ 高亮框内可直接点击、展开下拉框或输入体验，完成后点「下一步」
              </Typography>
            )}

            {fallbackMode && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.85 }}>
                注：当前页面暂无该元素（可能受数据、角色范围或屏幕宽度影响），已自动切换为居中说明。
              </Typography>
            )}
          </Box>
        )}

        {/* Sticky footer: progress + touch-friendly Prev/Next controls */}
        <Box sx={{ flexShrink: 0, mt: collapsed ? 0.75 : 1.25 }}>
          <LinearProgress variant="determinate" value={progress} sx={{ height: 4, borderRadius: 2 }} />

          <Box sx={{ mt: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
            <Box sx={{ display: 'flex', gap: 0.25 }}>
              <Button size="small" color="inherit" onClick={onSkip} sx={{ minWidth: 0, px: 0.75, minHeight: isNarrow ? 34 : 30 }}>
                {exitLabel}
              </Button>
              {mode === 'manual' && onBackToCenter && (
                <Button size="small" color="primary" onClick={onBackToCenter} sx={{ minWidth: 0, px: 0.75, minHeight: isNarrow ? 34 : 30 }}>
                  目录
                </Button>
              )}
            </Box>
            <Box sx={{ display: 'flex', gap: 0.75 }}>
              <Button size="small" variant="outlined" disabled={stepIndex === 0} onClick={onPrev} sx={{ minHeight: isNarrow ? 34 : 30 }}>
                上一步
              </Button>
              <Button size="small" variant="contained" onClick={onNext} sx={{ minHeight: isNarrow ? 34 : 30 }}>
                {stepIndex === totalSteps - 1 ? (mode === 'preview' ? '完成试播' : '完成本章') : '下一步'}
              </Button>
            </Box>
          </Box>
        </Box>
      </Paper>
    </Portal>
  );
};

export default TourOverlay;
