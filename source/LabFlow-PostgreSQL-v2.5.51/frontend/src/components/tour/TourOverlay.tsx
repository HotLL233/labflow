import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, Chip, IconButton, LinearProgress, Paper, Portal, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import type { TourChapter, TourStep } from './types';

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
  const cardRef = useRef<HTMLDivElement | null>(null);
  const targetElRef = useRef<HTMLElement | null>(null);
  const [cardSize, setCardSize] = useState({ width: 392, height: 240 });

  const measure = useCallback((shouldScroll: boolean) => {
    if (!step.selector) {
      targetElRef.current = null;
      setRect(null);
      setFallbackMode(true);
      return true;
    }
    let el: HTMLElement | null = null;
    try {
      el = document.querySelector(step.selector) as HTMLElement | null;
    } catch {
      targetElRef.current = null;
      setRect(null);
      setFallbackMode(true);
      return true;
    }
    if (!el) return false;
    const style = window.getComputedStyle(el);
    const bounds = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || (bounds.width === 0 && bounds.height === 0)) {
      return false;
    }
    targetElRef.current = el;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const inHeader = Boolean(el.closest('header.MuiAppBar-root'));
    const headerEl = document.querySelector('header.MuiAppBar-root') as HTMLElement | null;
    const headerH = headerEl ? Math.max(0, Math.ceil(headerEl.getBoundingClientRect().bottom)) : 0;

    if (shouldScroll && !inHeader) {
      // Keep first-row demo records cleanly visible below table headers instead of scrolling them under sticky thead
      const tableContainer = el.closest('.MuiTableContainer-root') as HTMLElement | null;
      if (tableContainer && (el.getAttribute('data-tour')?.endsWith('-demo-row') || el.matches('tbody tr:first-child'))) {
        if (tableContainer.scrollTop > 0) tableContainer.scrollTop = 0;
      }

      const manageContent = el.closest('[data-manage-content]') as HTMLElement | null;
      if (manageContent && el === manageContent) {
        manageContent.scrollTop = 0;
      } else {
        const cur = el.getBoundingClientRect();
        if (cur.height >= vh * 0.52) {
          // Tall section: align top right below sticky AppBar so headings are never clipped
          const delta = cur.top - (headerH + 12);
          if (Math.abs(delta) > 4) {
            window.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
          }
        } else {
          // Compact/normal control or table row: place in upper safe zone to leave generous space below for tooltip
          const desiredTop = Math.max(headerH + 16, Math.min(Math.round(vh * 0.2), vh - cur.height - 320));
          const tooHigh = cur.top < headerH + 8;
          const tooLow = cur.bottom > vh - 260;
          if (tooHigh || tooLow) {
            window.scrollBy({ top: cur.top - desiredTop, behavior: 'instant' as ScrollBehavior });
          }
        }
      }
    }

    const r = el.getBoundingClientRect();
    const pad = 6;
    const minTop = inHeader ? 0 : headerH;
    const clampedTop = Math.max(minTop, r.top - pad);
    const clampedBottom = Math.min(vh, Math.max(clampedTop + 4, r.bottom + pad));
    setRect({
      top: clampedTop,
      left: Math.max(0, r.left - pad),
      right: Math.min(vw, r.right + pad),
      bottom: clampedBottom,
    });
    setFallbackMode(false);
    return true;
  }, [step.selector]);

  useEffect(() => {
    setRect(null);
    setFallbackMode(false);
    targetElRef.current = null;
    let stopped = false;
    const startedAt = Date.now();
    let timer = 0;
    let resizeObserver: ResizeObserver | null = null;

    const attachObserver = () => {
      if (typeof ResizeObserver === 'undefined' || !targetElRef.current) return;
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(() => {
        if (!stopped) measure(false);
      });
      resizeObserver.observe(targetElRef.current);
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
    window.addEventListener('scroll', onUpdate, true);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onUpdate);
      window.removeEventListener('scroll', onUpdate, true);
    };
  }, [step, measure]);

  useLayoutEffect(() => {
    if (cardRef.current) {
      const b = cardRef.current.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) setCardSize({ width: b.width, height: b.height });
    }
  }, [step, rect, fallbackMode]);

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

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isNarrow = vw < 600;
  const progress = Math.round(((stepIndex + 1) / Math.max(1, totalSteps)) * 100);

  let cardStyle: React.CSSProperties;
  if (!rect) {
    cardStyle = { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
  } else if (isNarrow) {
    // On narrow phones, pin cleanly to bottom or top away from target
    const pinTop = rect.bottom > vh * 0.6;
    cardStyle = pinTop ? { top: 12, left: 12 } : { bottom: 12, left: 12 };
  } else {
    const margin = 12;
    const cw = Math.min(cardSize.width || 392, vw - margin * 2);
    const ch = Math.min(cardSize.height || 260, vh - margin * 2);
    const overlapArea = (top: number, left: number) => {
      const ox = Math.max(0, Math.min(left + cw, rect.right) - Math.max(left, rect.left));
      const oy = Math.max(0, Math.min(top + ch, rect.bottom) - Math.max(top, rect.top));
      return ox * oy;
    };
    const clampLeft = (x: number) => Math.min(Math.max(margin, x), Math.max(margin, vw - cw - margin));
    const clampTop = (y: number) => Math.min(Math.max(margin, y), Math.max(margin, vh - ch - margin));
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
      { top: clampTop(margin + 64), left: clampLeft(vw - cw - margin) },
      { top: clampTop(vh - ch - margin), left: margin },
    ].map(pos => ({
      top: clampTop(pos.top),
      left: clampLeft(pos.left),
      fitsRaw: pos.top >= margin && pos.top + ch <= vh - margin && pos.left >= margin && pos.left + cw <= vw - margin,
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
          width: 'min(400px, calc(100vw - 24px))',
          maxHeight: 'calc(100vh - 24px)',
          overflowY: 'auto',
          p: 2,
          borderRadius: '8px',
          border: '1px solid #1976d2',
          ...cardStyle,
        }}
      >
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}>
          <Box sx={{ minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
              <Chip label={chapter.title} size="small" variant="outlined" color="primary" />
              {badgeText && <Chip label={badgeText} size="small" color="secondary" variant="outlined" />}
              <Typography variant="caption" color="text.secondary">
                {stepIndex + 1} / {totalSteps}
              </Typography>
              {step.required && <Chip label="必填" size="small" color="error" />}
            </Box>
            <Typography variant="subtitle2" fontWeight={700} sx={{ mt: 1 }}>
              {step.title}
            </Typography>
          </Box>
          <IconButton size="small" aria-label={exitLabel} onClick={onSkip}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>

        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, lineHeight: 1.6 }}>
          {step.body}
        </Typography>

        {(step.how || step.example || step.pitfall) && (
          <Box sx={{ mt: 1.25, p: 1.25, borderRadius: '6px', bgcolor: '#f5f7fa', border: '1px solid #e2e8f0', display: 'grid', gap: 0.5 }}>
            {step.how && <Typography variant="caption"><strong>怎么填：</strong>{step.how}</Typography>}
            {step.example && <Typography variant="caption" color="primary.main"><strong>示例：</strong>{step.example}</Typography>}
            {step.pitfall && <Typography variant="caption" color="warning.dark"><strong>注意：</strong>{step.pitfall}</Typography>}
          </Box>
        )}

        {step.interactive && rect && (
          <Typography variant="caption" color="success.main" sx={{ display: 'block', mt: 1, fontWeight: 600 }}>
            ✓ 高亮框内可直接点击、展开下拉框或输入体验，完成后点「下一步」
          </Typography>
        )}

        {fallbackMode && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            注：当前页面暂无该元素（可能受数据、角色范围或屏幕宽度影响），已自动切换为居中说明。
          </Typography>
        )}

        <LinearProgress variant="determinate" value={progress} sx={{ mt: 1.5, height: 5, borderRadius: 3 }} />

        <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            <Button size="small" color="inherit" onClick={onSkip}>
              {exitLabel}
            </Button>
            {mode === 'manual' && onBackToCenter && (
              <Button size="small" color="primary" onClick={onBackToCenter}>
                目录
              </Button>
            )}
          </Box>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button size="small" variant="outlined" disabled={stepIndex === 0} onClick={onPrev}>
              上一步
            </Button>
            <Button size="small" variant="contained" onClick={onNext}>
              {stepIndex === totalSteps - 1 ? (mode === 'preview' ? '完成试播' : '完成本章') : '下一步'}
            </Button>
          </Box>
        </Box>
      </Paper>
    </Portal>
  );
};

export default TourOverlay;
