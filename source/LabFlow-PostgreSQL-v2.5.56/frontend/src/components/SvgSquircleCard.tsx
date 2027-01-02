import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildFigmaSquirclePath,
  compositeOverWhite,
  computeSvgGradientLine,
  mixOpaqueColor,
  parseCssLinearGradient,
  toRgba,
} from '../utils/squirclePath';

export interface SvgSquircleCardProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, 'color'> {
  background?: string;
  accentColor: string;
  strokeColor?: string;
  strokeMixWeight?: number;
  focusColor?: string;
  lift?: boolean;
  focusableRing?: boolean;
  clipContent?: boolean;
  radius?: number;
  smoothing?: number;
  strokeWidth?: number;
  contentPadding: number;
  contentAlign?: 'center' | 'left';
  shadowRest?: string;
  shadowHover?: string;
  contentStyle?: React.CSSProperties;
  'data-tour'?: string;
}

const checkSvgAndObserverSupport = (): boolean =>
  typeof document !== 'undefined' &&
  typeof document.createElementNS === 'function' &&
  typeof ResizeObserver !== 'undefined';

/**
 * Unified single-path SVG squircle card shared across all 6 large card sites.
 * Renders fill and equal-width opaque stroke on the exact same path d so diagonal
 * borders never thicken, clips content via a per-instance clipPath, applies
 * drop-shadow only to the SVG surface layer, and optionally renders a concentric focus ring.
 */
export const SvgSquircleCard: React.FC<SvgSquircleCardProps> = ({
  background,
  accentColor,
  strokeColor,
  strokeMixWeight = 0.55,
  focusColor,
  lift = true,
  focusableRing,
  clipContent = true,
  radius = 12,
  smoothing = 0.6,
  strokeWidth = 1.5,
  contentPadding,
  contentAlign = 'center',
  shadowRest,
  shadowHover,
  contentStyle,
  className,
  style,
  children,
  ...rest
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const svgSupported = useMemo(() => checkSvgAndObserverSupport(), []);

  const rawId = useId();
  const uid = useMemo(() => rawId.replace(/[^a-zA-Z0-9_-]/g, ''), [rawId]);
  const gradId = `lf-card-grad-${uid}`;
  const clipId = `lf-card-clip-${uid}`;

  useLayoutEffect(() => {
    if (!svgSupported) return undefined;
    const el = rootRef.current;
    if (!el) return undefined;

    const commitSize = (nextW: number, nextH: number) => {
      if (nextW <= 0 || nextH <= 0) return;
      const w = Math.round(nextW * 100) / 100;
      const h = Math.round(nextH * 100) / 100;
      setSize(prev => {
        if (prev && Math.abs(prev.width - w) < 0.25 && Math.abs(prev.height - h) < 0.25) {
          return prev;
        }
        return { width: w, height: h };
      });
    };

    const rect = el.getBoundingClientRect();
    commitSize(rect.width, rect.height);

    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const borderBox = Array.isArray(entry.borderBoxSize)
        ? entry.borderBoxSize[0]
        : (entry.borderBoxSize as unknown as ResizeObserverSize | undefined);
      const nextW = borderBox?.inlineSize ?? el.offsetWidth;
      const nextH = borderBox?.blockSize ?? el.offsetHeight;
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        commitSize(nextW, nextH);
      });
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [svgSupported]);

  const parsedGradient = useMemo(() => parseCssLinearGradient(background), [background]);
  const opaqueStops = useMemo(
    () =>
      parsedGradient
        ? parsedGradient.stops.map(stop => ({
            offset: stop.offset,
            color: compositeOverWhite(stop.color),
          }))
        : null,
    [parsedGradient],
  );
  const lightFillColor = opaqueStops?.[0]?.color || compositeOverWhite(background || '#ffffff');
  const resolvedStrokeColor = useMemo(
    () => strokeColor || mixOpaqueColor(accentColor, lightFillColor, strokeMixWeight),
    [strokeColor, accentColor, lightFillColor, strokeMixWeight],
  );
  const resolvedFocusColor = focusColor || accentColor;
  const showFocusRing = focusableRing ?? lift;
  const resolvedShadowRest =
    shadowRest || `drop-shadow(0 10px 24px ${toRgba(accentColor, 0.14)})`;
  const resolvedShadowHover =
    shadowHover || `drop-shadow(0 14px 28px ${toRgba(accentColor, 0.2)})`;

  const activeSvg = Boolean(svgSupported && size && size.width > 0 && size.height > 0);

  const geometry = useMemo(() => {
    if (!activeSvg || !size) return null;
    const mainPath = buildFigmaSquirclePath(
      size.width,
      size.height,
      radius,
      smoothing,
      strokeWidth / 2,
    );
    const focusPath = showFocusRing
      ? buildFigmaSquirclePath(size.width, size.height, radius, smoothing, -3)
      : '';
    const gradLine = parsedGradient
      ? computeSvgGradientLine(size.width, size.height, parsedGradient.angleDeg)
      : null;
    return { mainPath, focusPath, gradLine };
  }, [activeSvg, size, radius, smoothing, strokeWidth, showFocusRing, parsedGradient]);

  const rootClassName = [
    'lf-svg-card',
    lift ? 'lf-svg-card--lift' : '',
    activeSvg ? '' : 'lf-svg-card--fallback',
    className || '',
  ]
    .filter(Boolean)
    .join(' ');

  const rootStyle = {
    '--lf-shadow-rest': resolvedShadowRest,
    '--lf-shadow-hover': resolvedShadowHover,
    '--lf-focus-color': resolvedFocusColor,
    ...(activeSvg
      ? {
          background: 'transparent',
          border: 'none',
          borderRadius: 0,
          boxShadow: 'none',
        }
      : {
          borderRadius: `${radius}px`,
          background: background || '#ffffff',
          border: `${strokeWidth}px solid ${resolvedStrokeColor}`,
          padding: Math.max(0, contentPadding - strokeWidth),
          boxShadow: `0 10px 24px ${toRgba(accentColor, 0.14)}`,
          textAlign: contentAlign,
        }),
    ...style,
  } as React.CSSProperties & Record<`--${string}`, string>;

  return (
    <div ref={rootRef} className={rootClassName} style={rootStyle} {...rest}>
      {activeSvg && size && geometry && (
        <>
          <svg
            className="lf-svg-card-bg"
            aria-hidden="true"
            focusable="false"
            width={size.width}
            height={size.height}
            viewBox={`0 0 ${size.width} ${size.height}`}
          >
            <defs>
              {opaqueStops && geometry.gradLine && (
                <linearGradient
                  id={gradId}
                  gradientUnits="userSpaceOnUse"
                  x1={geometry.gradLine.x1}
                  y1={geometry.gradLine.y1}
                  x2={geometry.gradLine.x2}
                  y2={geometry.gradLine.y2}
                >
                  {opaqueStops.map((stop, idx) => (
                    <stop key={idx} offset={stop.offset} stopColor={stop.color} />
                  ))}
                </linearGradient>
              )}
              {clipContent && (
                <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
                  <path d={geometry.mainPath} />
                </clipPath>
              )}
            </defs>
            <path
              data-role="card-surface"
              d={geometry.mainPath}
              fill={opaqueStops ? `url(#${gradId})` : lightFillColor}
              stroke={resolvedStrokeColor}
              strokeWidth={strokeWidth}
              strokeLinejoin="round"
            />
          </svg>
          {showFocusRing && geometry.focusPath && (
            <svg
              className="lf-svg-card-focus"
              aria-hidden="true"
              focusable="false"
              width={size.width}
              height={size.height}
              viewBox={`0 0 ${size.width} ${size.height}`}
            >
              <path
                data-role="card-focus-ring"
                d={geometry.focusPath}
                fill="none"
                stroke={resolvedFocusColor}
                strokeWidth={2.5}
                strokeLinejoin="round"
              />
            </svg>
          )}
          <div
            className="lf-svg-card-content"
            style={{
              position: 'relative',
              zIndex: 1,
              width: '100%',
              height: '100%',
              boxSizing: 'border-box',
              padding: contentPadding,
              textAlign: contentAlign,
              clipPath: clipContent ? `url(#${clipId})` : undefined,
              ...contentStyle,
            }}
          >
            {children}
          </div>
        </>
      )}
      {!activeSvg && children}
    </div>
  );
};

export default SvgSquircleCard;
