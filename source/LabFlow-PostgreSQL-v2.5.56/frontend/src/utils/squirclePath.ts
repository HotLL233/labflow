export interface GradientStop {
  color: string;
  offset: string;
}

export interface ParsedGradient {
  angleDeg: number;
  stops: GradientStop[];
}

/** Neutral slate hairline accent; 55% mix over #ffffff gives opaque #e2e8ef. */
export const NEUTRAL_CARD_BORDER_ACCENT = '#cbd5e1';

const fmt = (value: number): string => Number(value.toFixed(4)).toString();

/**
 * Compute exact closed-form Figma iOS smooth-corner SVG path (C + A + C per corner).
 * Positive inset moves the path inward (e.g. 0.75 for a centered 1.5px stroke);
 * negative inset expands the path outward (e.g. -3 for a concentric focus-visible ring).
 */
export function buildFigmaSquirclePath(
  width: number,
  height: number,
  radius = 12,
  smoothing = 0.6,
  inset = 0,
): string {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return '';
  const bw = width - 2 * inset;
  const bh = height - 2 * inset;
  if (bw <= 0 || bh <= 0) return '';

  const x0 = inset;
  const y0 = inset;
  const x1 = width - inset;
  const y1 = height - inset;

  const maxHalf = Math.min(bw, bh) / 2;
  const r = Math.min(Math.max(0, radius - inset), maxHalf);
  if (r <= 0.001) {
    return `M ${fmt(x0)} ${fmt(y0)} L ${fmt(x1)} ${fmt(y0)} L ${fmt(x1)} ${fmt(y1)} L ${fmt(x0)} ${fmt(y1)} Z`;
  }

  const p = Math.min((1 + Math.max(0, smoothing)) * r, maxHalf);
  const sEff = Math.max(0, p / r - 1);
  const theta = (Math.PI / 4) * sEff;

  if (theta < 1e-6) {
    return [
      `M ${fmt(x0 + r)} ${fmt(y0)}`,
      `L ${fmt(x1 - r)} ${fmt(y0)}`,
      `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1)} ${fmt(y0 + r)}`,
      `L ${fmt(x1)} ${fmt(y1 - r)}`,
      `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1 - r)} ${fmt(y1)}`,
      `L ${fmt(x0 + r)} ${fmt(y1)}`,
      `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x0)} ${fmt(y1 - r)}`,
      `L ${fmt(x0)} ${fmt(y0 + r)}`,
      `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x0 + r)} ${fmt(y0)}`,
      'Z',
    ].join(' ');
  }

  const xArc = r * (1 - Math.cos(theta));
  const yArc = r * (1 - Math.sin(theta));
  const cp2 = yArc + xArc / Math.tan(theta);
  const cp1 = cp2 + (p - cp2) / 3;

  return [
    `M ${fmt(x0 + p)} ${fmt(y0)}`,
    `L ${fmt(x1 - p)} ${fmt(y0)}`,
    `C ${fmt(x1 - cp1)} ${fmt(y0)} ${fmt(x1 - cp2)} ${fmt(y0)} ${fmt(x1 - yArc)} ${fmt(y0 + xArc)}`,
    `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1 - xArc)} ${fmt(y0 + yArc)}`,
    `C ${fmt(x1)} ${fmt(y0 + cp2)} ${fmt(x1)} ${fmt(y0 + cp1)} ${fmt(x1)} ${fmt(y0 + p)}`,
    `L ${fmt(x1)} ${fmt(y1 - p)}`,
    `C ${fmt(x1)} ${fmt(y1 - cp1)} ${fmt(x1)} ${fmt(y1 - cp2)} ${fmt(x1 - xArc)} ${fmt(y1 - yArc)}`,
    `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1 - yArc)} ${fmt(y1 - xArc)}`,
    `C ${fmt(x1 - cp2)} ${fmt(y1)} ${fmt(x1 - cp1)} ${fmt(y1)} ${fmt(x1 - p)} ${fmt(y1)}`,
    `L ${fmt(x0 + p)} ${fmt(y1)}`,
    `C ${fmt(x0 + cp1)} ${fmt(y1)} ${fmt(x0 + cp2)} ${fmt(y1)} ${fmt(x0 + yArc)} ${fmt(y1 - xArc)}`,
    `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x0 + xArc)} ${fmt(y1 - yArc)}`,
    `C ${fmt(x0)} ${fmt(y1 - cp2)} ${fmt(x0)} ${fmt(y1 - cp1)} ${fmt(x0)} ${fmt(y1 - p)}`,
    `L ${fmt(x0)} ${fmt(y0 + p)}`,
    `C ${fmt(x0)} ${fmt(y0 + cp1)} ${fmt(x0)} ${fmt(y0 + cp2)} ${fmt(x0 + xArc)} ${fmt(y0 + yArc)}`,
    `A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x0 + yArc)} ${fmt(y0 + xArc)}`,
    `C ${fmt(x0 + cp2)} ${fmt(y0)} ${fmt(x0 + cp1)} ${fmt(y0)} ${fmt(x0 + p)} ${fmt(y0)}`,
    'Z',
  ].join(' ');
}

export function parseColorToRgba(input: string): [number, number, number, number] | null {
  const s = input.trim();
  if (!s) return null;

  const hex = s.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3) {
      return [
        parseInt(raw[0] + raw[0], 16),
        parseInt(raw[1] + raw[1], 16),
        parseInt(raw[2] + raw[2], 16),
        1,
      ];
    }
    const alpha = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
      alpha,
    ];
  }

  const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgb) {
    const alpha = rgb[4] !== undefined ? Math.max(0, Math.min(1, Number(rgb[4]))) : 1;
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[3])))),
      alpha,
    ];
  }

  return null;
}

export function parseColorToRgb(input: string): [number, number, number] | null {
  const rgba = parseColorToRgba(input);
  return rgba ? [rgba[0], rgba[1], rgba[2]] : null;
}

const toHex2 = (n: number): string =>
  Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/**
 * Composite translucent color stops over opaque #ffffff so SVG fills stay 100% opaque
 * and filter: drop-shadow casts a uniform silhouette shadow without hollow stroke rings.
 */
export function compositeOverWhite(color: string): string {
  const rgba = parseColorToRgba(color);
  if (!rgba) return color;
  const [r, g, b, a] = rgba;
  if (a >= 1) return color;
  return `#${toHex2(r * a + 255 * (1 - a))}${toHex2(g * a + 255 * (1 - a))}${toHex2(b * a + 255 * (1 - a))}`;
}

/**
 * Compute opaque sRGB mix equivalent to color-mix(in srgb, accentColor w, lightFillColor (1 - w)).
 * Never emits alpha so the stroke cannot show background seams.
 */
export function mixOpaqueColor(
  accentColor: string,
  lightFillColor: string,
  accentWeight = 0.55,
): string {
  const c1 = parseColorToRgb(accentColor);
  const c2 = parseColorToRgb(lightFillColor);
  if (!c1 || !c2) {
    if (c1) return `#${toHex2(c1[0])}${toHex2(c1[1])}${toHex2(c1[2])}`;
    return accentColor || '#94a3b8';
  }
  const w = Math.max(0, Math.min(1, accentWeight));
  const r = c1[0] * w + c2[0] * (1 - w);
  const g = c1[1] * w + c2[1] * (1 - w);
  const b = c1[2] * w + c2[2] * (1 - w);
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}

export function toRgba(color: string, alpha: number): string {
  const rgb = parseColorToRgb(color);
  if (!rgb) return `rgba(15, 23, 42, ${alpha})`;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

const SIDE_KEYWORD_ANGLES: Record<string, number> = {
  'to top': 0,
  'to top right': 45,
  'to right top': 45,
  'to right': 90,
  'to bottom right': 135,
  'to right bottom': 135,
  'to bottom': 180,
  'to bottom left': 225,
  'to left bottom': 225,
  'to left': 270,
  'to top left': 315,
  'to left top': 315,
};

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function parseCssLinearGradient(background: string | undefined): ParsedGradient | null {
  if (!background) return null;
  const trimmed = background.trim();
  const match = trimmed.match(/^linear-gradient\(([\s\S]*)\)$/i);
  if (!match) return null;

  const args = splitTopLevelCommas(match[1]);
  if (args.length < 2) return null;

  let angleDeg = 180;
  let stopArgs = args;
  const first = args[0].toLowerCase();
  const degMatch = first.match(/^(-?[\d.]+)deg$/);
  if (degMatch) {
    angleDeg = Number(degMatch[1]);
    stopArgs = args.slice(1);
  } else if (Object.prototype.hasOwnProperty.call(SIDE_KEYWORD_ANGLES, first)) {
    angleDeg = SIDE_KEYWORD_ANGLES[first];
    stopArgs = args.slice(1);
  }

  if (stopArgs.length < 2) return null;

  const count = stopArgs.length;
  const stops: GradientStop[] = stopArgs.map((raw, index) => {
    const offsetMatch = raw.match(/^(.*?)\s+([\d.]+%)$/);
    if (offsetMatch) {
      return { color: offsetMatch[1].trim(), offset: offsetMatch[2] };
    }
    const pct = count === 1 ? 0 : (index / (count - 1)) * 100;
    return { color: raw.trim(), offset: `${fmt(pct)}%` };
  });

  return { angleDeg, stops };
}

/**
 * Exact CSS Image Values Level 3 linear-gradient line in userSpaceOnUse coordinates.
 * Matches CSS linear-gradient(<angle>) pixel-for-pixel across any card aspect ratio.
 */
export function computeSvgGradientLine(
  width: number,
  height: number,
  angleDeg: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return {
    x1: Number((cx - half * dx).toFixed(4)),
    y1: Number((cy - half * dy).toFixed(4)),
    x2: Number((cx + half * dx).toFixed(4)),
    y2: Number((cy + half * dy).toFixed(4)),
  };
}
