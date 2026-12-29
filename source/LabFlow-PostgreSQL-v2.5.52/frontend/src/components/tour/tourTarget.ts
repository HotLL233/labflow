/**
 * Cross-viewport target selection, semantic fingerprinting, resolution, and safe scrolling
 * for LabFlow operation tours.
 *
 * Goal: Any built-in step OR desktop-recorded step resolves cleanly across wide desktop,
 * narrow split-pane, tablet, and mobile viewports (even when responsive layouts swap
 * desktop <table> rows to mobile <Card> lists or collapse navigation into drawers).
 */

export type TourTargetKind = 'b' | 't' | 'i' | 's' | 'c' | 'a' | 'r';
export type TourTargetRegion = 'd' | 'h' | 'n' | 'mc' | 'm' | 'g';

export interface TourTargetFingerprint {
  kind: TourTargetKind;
  region: TourTargetRegion;
  index: number;
  label: string;
}

export interface BuiltCrossScreenTarget {
  selector: string;
  isStable: boolean;
  hintLabel: string;
  fingerprint: TourTargetFingerprint | null;
  encodedHint?: string;
  targetEl: Element | null;
}

export interface ResolvedTourTarget {
  element: HTMLElement | null;
  strategy: 'exact' | 'equivalent' | 'semantic' | 'title-fallback' | 'none';
  responsiveNote?: string;
}

export interface SafeViewport {
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
}

const FINGERPRINT_PREFIX = '~1|';
const MAX_HINT_CHARS = 80;

/**
 * Broad layout containers that should NOT hijack clicks when an admin explicitly clicks
 * a distinct button/input/tab/chip inside them during recording.
 */
const BROAD_CONTAINER_TOURS = new Set([
  'top-nav',
  'home-cards',
  'manage-nav',
  'rec-table-area',
  'rec-filters',
  'si-record-list',
  'si-form-grid',
  'wl-filters',
  'aux-filter',
  'aux-meta',
  'rd-row-actions',
  'personnel-change-main',
  'rd-stats-main',
  'si-stats-main',
  'workload-report-main',
]);

const CROSS_VIEWPORT_EQUIVALENTS: Record<string, { selectors: string[]; note: string }> = {
  'top-nav': {
    selectors: ['[data-tour="mobile-nav-menu"]', '[data-tour="mobile-bottom-nav"]'],
    note: '移动端菜单已收纳至左上角「≡」与底部导航栏',
  },
  'top-nav-help': {
    selectors: ['[data-tour="mobile-nav-help"]', '[data-tour="mobile-nav-menu"]'],
    note: '移动端可直接点击底部「帮助与反馈」进入',
  },
  'top-nav-manage': {
    selectors: ['[data-tour="mobile-nav-menu"]'],
    note: '移动端请点击左上角「≡」菜单进入「管理」工作区',
  },
  'manage-nav': {
    selectors: ['[data-tour="mobile-nav-menu"]'],
    note: '移动端管理分组收纳在左上角「≡」抽屉中，点击可切换模块',
  },
};

const KIND_LABELS: Record<TourTargetKind, string> = {
  b: '按钮',
  t: '标签页',
  i: '输入框',
  s: '开关/勾选',
  c: '标签',
  a: '链接/菜单项',
  r: '区块',
};

const VALID_KINDS = new Set<string>(['b', 't', 'i', 's', 'c', 'a', 'r']);
const VALID_REGIONS = new Set<string>(['d', 'h', 'n', 'mc', 'm', 'g']);

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function normalizeMatchText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[*＊:：]+$/g, '')
    .trim();
}

/**
 * Strip dynamic numeric/count suffixes so e.g. "全部 (12)" still matches "全部 (1)"
 * and "备份(2)" still matches "备份(5)".
 */
export function stripDynamicCountSuffix(label: string): string {
  return normalizeMatchText(label)
    .replace(/\s*[（(]\s*\d+\s*(?:项|步|条|s|秒)?\s*[)）]\s*$/i, '')
    .replace(/\s+\d+\s*$/, '')
    .trim();
}

export function isFingerprintHint(hint?: string | null): boolean {
  return typeof hint === 'string' && hint.startsWith(FINGERPRINT_PREFIX);
}

export function encodeTargetFingerprint(fp: TourTargetFingerprint | null): string | undefined {
  if (!fp) return undefined;
  const cleanLabel = normalizeMatchText(fp.label).replace(/\|/g, ' ').trim();
  if (!cleanLabel) return undefined;
  const idx = Number.isInteger(fp.index) && fp.index >= 0 ? Math.min(fp.index, 99) : 0;
  const header = `${FINGERPRINT_PREFIX}${fp.kind}|${fp.region}|${idx}|`;
  const maxLabelLen = Math.max(1, MAX_HINT_CHARS - header.length);
  const clipped = Array.from(cleanLabel).slice(0, maxLabelLen).join('').trim();
  if (!clipped) return undefined;
  return `${header}${clipped}`;
}

export function decodeTargetFingerprint(hint?: string | null): TourTargetFingerprint | null {
  if (!isFingerprintHint(hint)) return null;
  const body = (hint as string).slice(FINGERPRINT_PREFIX.length);
  const parts = body.split('|');
  if (parts.length < 4) return null;
  const [kindRaw, regionRaw, indexRaw, ...rest] = parts;
  if (!VALID_KINDS.has(kindRaw) || !VALID_REGIONS.has(regionRaw)) return null;
  const idx = Number.parseInt(indexRaw, 10);
  const label = normalizeMatchText(rest.join('|'));
  if (!label) return null;
  return {
    kind: kindRaw as TourTargetKind,
    region: regionRaw as TourTargetRegion,
    index: Number.isFinite(idx) && idx >= 0 ? idx : 0,
    label,
  };
}

export function describeTargetFingerprint(fp: TourTargetFingerprint | null): string {
  if (!fp) return '';
  return `${KIND_LABELS[fp.kind]}「${fp.label}」`;
}

export function getSafeViewport(win: Window = window): SafeViewport {
  const vv = win.visualViewport;
  if (vv && vv.width > 0 && vv.height > 0) {
    return {
      width: Math.round(vv.width),
      height: Math.round(vv.height),
      offsetTop: Math.round(vv.offsetTop || 0),
      offsetLeft: Math.round(vv.offsetLeft || 0),
    };
  }
  return {
    width: win.innerWidth || 1280,
    height: win.innerHeight || 800,
    offsetTop: 0,
    offsetLeft: 0,
  };
}

/**
 * Determine whether an element is genuinely rendered and interactive in the current viewport.
 * Rejects hidden CSS branches, aria-hidden modals, and off-screen closed keepMounted Drawers.
 */
export function isElementVisiblyRendered(el: Element | null, win: Window = window): el is HTMLElement {
  if (!el || !(el instanceof Element)) return false;
  if ('isConnected' in el && !el.isConnected) return false;
  if (el.closest('[data-tour-ui]')) return false;
  if (el.closest('[hidden], [inert], .MuiModal-hidden')) return false;

  // Reject elements inside aria-hidden containers (e.g. background behind modal or closed keepMounted Drawer)
  const hiddenAncestor = el.closest('[aria-hidden="true"]');
  if (hiddenAncestor) return false;

  const style = win.getComputedStyle(el);
  if (
    style.display === 'none'
    || style.visibility === 'hidden'
    || style.visibility === 'collapse'
    || style.opacity === '0'
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;

  // Guard against closed fixed Drawers parked off-screen via CSS transform
  const vp = getSafeViewport(win);
  let cur: Element | null = el;
  while (cur && cur.tagName.toLowerCase() !== 'body') {
    const cs = win.getComputedStyle(cur);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
      return false;
    }
    if (cs.position === 'fixed') {
      const fRect = cur.getBoundingClientRect();
      if (fRect.right <= 2 || fRect.left >= vp.width - 2 || fRect.bottom <= 2 || fRect.top >= vp.height - 2) {
        return false;
      }
      if (rect.right <= 2 || rect.left >= vp.width - 2) {
        return false;
      }
      break;
    }
    cur = cur.parentElement;
  }

  return true;
}

function getCleanElementText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('.MuiTouchRipple-root, .MuiBadge-badge, style, script').forEach(node => node.remove());
  return normalizeMatchText(clone.textContent);
}

function detectElementKindAndControl(rawEl: Element): { control: Element; kind: TourTargetKind } {
  const chip = rawEl.closest('.MuiChip-root');
  if (chip) return { control: chip, kind: 'c' };

  const tab = rawEl.closest('[role="tab"]');
  if (tab) return { control: tab, kind: 't' };

  const controlLabel = rawEl.closest('.MuiFormControlLabel-root');
  if (controlLabel) return { control: controlLabel, kind: 's' };

  const switchEl = rawEl.closest('[role="switch"], .MuiSwitch-root');
  if (switchEl) return { control: switchEl, kind: 's' };

  const listBtn = rawEl.closest('.MuiListItemButton-root');
  if (listBtn) return { control: listBtn, kind: 'a' };

  const formControl = rawEl.closest('.MuiFormControl-root');
  if (formControl) {
    // Only snap to FormControl if the user didn't click an explicit button inside it (like clear icon)
    const innerBtn = rawEl.closest('button');
    if (innerBtn && formControl.contains(innerBtn)) {
      const aria = normalizeMatchText(innerBtn.getAttribute('aria-label'));
      if (aria && !/^(open|打开|清除|clear)$/i.test(aria)) {
        return { control: innerBtn, kind: 'b' };
      }
    }
    return { control: formControl, kind: 'i' };
  }

  const btn = rawEl.closest('button, [role="button"]');
  if (btn) return { control: btn, kind: 'b' };

  const link = rawEl.closest('a[href]');
  if (link) return { control: link, kind: 'a' };

  const rawTag = rawEl.tagName.toLowerCase();
  if (rawTag === 'input') {
    const type = (rawEl.getAttribute('type') || '').toLowerCase();
    if (type === 'checkbox' || type === 'radio') return { control: rawEl, kind: 's' };
    return { control: rawEl, kind: 'i' };
  }
  if (rawTag === 'textarea' || rawTag === 'select') {
    return { control: rawEl, kind: 'i' };
  }

  return { control: rawEl, kind: 'r' };
}

function detectRegion(el: Element): TourTargetRegion {
  if (el.closest('[role="dialog"], .MuiDialog-root, .MuiDrawer-paper')) {
    if (el.closest('[data-tour="manage-nav"]')) return 'n';
    return 'd';
  }
  if (el.closest('header.MuiAppBar-root')) return 'h';
  if (el.closest('[data-tour="manage-nav"]')) return 'n';
  if (el.closest('[data-manage-content]')) return 'mc';
  if (el.closest('main')) return 'm';
  return 'g';
}

export function extractSemanticLabel(control: Element, kind: TourTargetKind): string {
  if (kind === 'i') {
    const labelEl = control.querySelector('label, .MuiFormLabel-root, .MuiInputLabel-root');
    const fromLabel = labelEl ? normalizeMatchText(labelEl.textContent) : '';
    if (fromLabel) return fromLabel;

    const inputEl = control.matches('input, textarea, select')
      ? control
      : control.querySelector('input:not([type="hidden"]), textarea, select, [role="combobox"]');
    const aria = normalizeMatchText(control.getAttribute('aria-label') || inputEl?.getAttribute('aria-label'));
    if (aria) return aria;
    const placeholder = normalizeMatchText(inputEl?.getAttribute('placeholder'));
    if (placeholder) return placeholder;
    const name = normalizeMatchText(inputEl?.getAttribute('name'));
    if (name) return name;
    return '';
  }

  if (kind === 's') {
    const labelEl = control.querySelector('.MuiFormControlLabel-label');
    const fromLabel = labelEl ? normalizeMatchText(labelEl.textContent) : '';
    if (fromLabel) return fromLabel;
    const inputEl = control.matches('input') ? control : control.querySelector('input');
    const aria = normalizeMatchText(control.getAttribute('aria-label') || inputEl?.getAttribute('aria-label'));
    if (aria) return aria;
    return getCleanElementText(control);
  }

  if (kind === 'b' || kind === 't' || kind === 'c' || kind === 'a') {
    const text = getCleanElementText(control);
    if (text && text.length <= 40) return text;
    const aria = normalizeMatchText(control.getAttribute('aria-label'));
    if (aria) return aria;
    const title = normalizeMatchText(control.getAttribute('title'));
    if (title) return title;
    return text.slice(0, 40);
  }

  const aria = normalizeMatchText(control.getAttribute('aria-label'));
  if (aria) return aria;
  const heading = control.querySelector('h1, h2, h3, h4, h5, h6');
  const hText = heading ? normalizeMatchText(heading.textContent) : '';
  if (hText && hText.length <= 40) return hText;
  return '';
}

function getCandidateSelectorForKind(kind: TourTargetKind): string {
  switch (kind) {
    case 'b':
      return 'button, [role="button"]';
    case 't':
      return '[role="tab"]';
    case 'i':
      return '.MuiFormControl-root, input:not([type="hidden"]), textarea, select';
    case 's':
      return '.MuiFormControlLabel-root, [role="switch"], .MuiSwitch-root, input[type="checkbox"], input[type="radio"]';
    case 'c':
      return '.MuiChip-root';
    case 'a':
      return 'a[href], .MuiListItemButton-root';
    default:
      return '[data-tour], .MuiCard-root, .MuiPaper-root, tr';
  }
}

function getCrossKindFallbackSelectors(kind: TourTargetKind): string[] {
  // Responsive UIs sometimes render desktop buttons/links as chips or list items, or switches as chips
  switch (kind) {
    case 'b':
      return ['a[href], .MuiListItemButton-root, .MuiChip-root'];
    case 'c':
      return ['button, [role="button"], .MuiFormControlLabel-root'];
    case 's':
      return ['.MuiChip-root, button[role="switch"], button'];
    case 'a':
      return ['button, [role="button"], [role="tab"]'];
    case 't':
      return ['button, .MuiChip-root'];
    default:
      return [];
  }
}

function getRegionRoot(region: TourTargetRegion, doc: Document, win: Window): Element | null {
  if (region === 'd') {
    const dialogs = Array.from(doc.querySelectorAll('.MuiDialog-paper, [role="dialog"], .MuiDrawer-paper'))
      .filter(node => isElementVisiblyRendered(node, win));
    return dialogs[dialogs.length - 1] || null;
  }
  if (region === 'h') return doc.querySelector('header.MuiAppBar-root');
  if (region === 'n') return doc.querySelector('[data-tour="manage-nav"]');
  if (region === 'mc') return doc.querySelector('[data-manage-content]');
  if (region === 'm') return doc.querySelector('main');
  return doc.body;
}

function scoreLabelMatch(targetLabel: string, candidateLabel: string): number {
  const a = normalizeMatchText(targetLabel).toLowerCase();
  const b = normalizeMatchText(candidateLabel).toLowerCase();
  if (!a || !b) return 0;
  if (a === b) return 100;

  const aBase = stripDynamicCountSuffix(a);
  const bBase = stripDynamicCountSuffix(b);
  if (aBase && bBase && aBase === bBase) return 94;

  // Match if one cleanly contains the other and lengths are reasonably close
  if (aBase.length >= 2 && bBase.length >= 2) {
    if (bBase.startsWith(aBase) || aBase.startsWith(bBase)) return 82;
    if (bBase.includes(aBase) && bBase.length <= aBase.length + 14) return 74;
    if (aBase.includes(bBase) && aBase.length <= bBase.length + 14) return 70;
  }
  return 0;
}

function computeSemanticIndex(
  control: Element,
  kind: TourTargetKind,
  region: TourTargetRegion,
  label: string,
  doc: Document,
  win: Window,
): number {
  const scope = getRegionRoot(region, doc, win) || doc.body;
  const selector = getCandidateSelectorForKind(kind);
  const siblings = Array.from(scope.querySelectorAll(selector)).filter(node => {
    if (!isElementVisiblyRendered(node, win)) return false;
    const candLabel = extractSemanticLabel(node, kind);
    return scoreLabelMatch(label, candLabel) >= 90;
  });
  const idx = siblings.indexOf(control);
  return idx >= 0 ? idx : 0;
}

export function extractTargetFingerprint(
  el: Element | null,
  doc: Document = document,
  win: Window = window,
): TourTargetFingerprint | null {
  if (!el) return null;
  const { control, kind } = detectElementKindAndControl(el);
  const label = extractSemanticLabel(control, kind);
  if (!label) return null;
  const region = detectRegion(control);
  const index = computeSemanticIndex(control, kind, region, label, doc, win);
  return { kind, region, index, label };
}

function buildFallbackCssPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  let hops = 0;
  while (cur && cur.tagName.toLowerCase() !== 'body' && hops < 6) {
    const dt = cur.getAttribute('data-tour');
    if (dt) {
      parts.unshift(`[data-tour="${escapeAttrValue(dt)}"]`);
      break;
    }
    if (cur.hasAttribute('data-manage-content')) {
      parts.unshift('[data-manage-content]');
      break;
    }
    const tag = cur.tagName.toLowerCase();
    if (tag === 'main' || tag === 'header' || tag === 'nav') {
      parts.unshift(tag);
      break;
    }
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      parts.unshift(tag);
      break;
    }
    const sameTagSiblings = Array.from(parent.children).filter(child => child.tagName === cur!.tagName);
    if (sameTagSiblings.length > 1) {
      const idx = sameTagSiblings.indexOf(cur) + 1;
      parts.unshift(`${tag}:nth-of-type(${idx})`);
    } else {
      parts.unshift(tag);
    }
    cur = parent;
    hops++;
  }
  return parts.join(' > ');
}

/**
 * Upgraded recorder selector builder:
 * 1. Snaps cleanly to atomic controls without letting broad containers hijack button clicks.
 * 2. Prefers explicit [data-tour] / [data-testid] / aria-label / name / stable #id.
 * 3. Always extracts a compact cross-viewport semantic fingerprint (~1|...) so even a
 *    desktop structural path automatically re-finds the matching control in mobile cards.
 */
export function buildCrossScreenSelector(
  rawEl: Element | null,
  doc: Document = document,
  win: Window = window,
): BuiltCrossScreenTarget {
  if (!rawEl) {
    return { selector: '', isStable: false, hintLabel: '', fingerprint: null, targetEl: null };
  }

  const { control, kind } = detectElementKindAndControl(rawEl);
  const isDistinctControl = kind !== 'r';
  const fingerprint = extractTargetFingerprint(control, doc, win);
  const encodedHint = encodeTargetFingerprint(fingerprint);

  // 1. Check explicit data-tour / data-testid on the control or close atomic wrapper
  let probe: Element | null = control;
  for (let depth = 0; depth < 3 && probe; depth++) {
    const dt = probe.getAttribute('data-tour');
    if (dt && (!isDistinctControl || depth === 0 || !BROAD_CONTAINER_TOURS.has(dt))) {
      const label = fingerprint?.label || extractSemanticLabel(probe, kind) || dt;
      return {
        selector: `[data-tour="${escapeAttrValue(dt)}"]`,
        isStable: true,
        hintLabel: label,
        fingerprint,
        encodedHint,
        targetEl: probe,
      };
    }
    const tid = probe.getAttribute('data-testid');
    if (tid && (!isDistinctControl || depth === 0)) {
      const label = fingerprint?.label || extractSemanticLabel(probe, kind) || tid;
      return {
        selector: `[data-testid="${escapeAttrValue(tid)}"]`,
        isStable: true,
        hintLabel: label,
        fingerprint,
        encodedHint,
        targetEl: probe,
      };
    }
    probe = probe.parentElement;
  }

  // 2. Explicit aria-label on control
  const aria = normalizeMatchText(control.getAttribute('aria-label'));
  if (aria && aria.length <= 60) {
    const tag = control.tagName.toLowerCase();
    return {
      selector: `${tag}[aria-label="${escapeAttrValue(aria)}"]`,
      isStable: true,
      hintLabel: fingerprint?.label || aria,
      fingerprint,
      encodedHint,
      targetEl: control,
    };
  }

  // 3. Input name attribute
  const inputTarget = control.matches('input, textarea, select')
    ? control
    : control.querySelector('input[name], textarea[name], select[name]');
  const name = normalizeMatchText(inputTarget?.getAttribute('name'));
  if (name && name.length <= 60 && inputTarget) {
    const tag = inputTarget.tagName.toLowerCase();
    return {
      selector: `${tag}[name="${escapeAttrValue(name)}"]`,
      isStable: true,
      hintLabel: fingerprint?.label || name,
      fingerprint,
      encodedHint,
      targetEl: control,
    };
  }

  // 4. Stable non-generated DOM id
  const id = control.getAttribute('id')?.trim();
  if (id && !/^:?r[0-9a-z]+:?$/i.test(id) && !/^mui-/i.test(id)) {
    return {
      selector: `#${id.replace(/[^a-zA-Z0-9_-]/g, '\\$&')}`,
      isStable: true,
      hintLabel: fingerprint?.label || id,
      fingerprint,
      encodedHint,
      targetEl: control,
    };
  }

  // 5. Structural fallback path + cross-viewport semantic fingerprint
  const selector = buildFallbackCssPath(control);
  return {
    selector,
    isStable: Boolean(fingerprint && fingerprint.label.length >= 2),
    hintLabel: fingerprint?.label || getCleanElementText(control).slice(0, 32),
    fingerprint,
    encodedHint,
    targetEl: control,
  };
}

function queryFirstVisible(selector: string, doc: Document, win: Window): HTMLElement | null {
  if (!selector || !selector.trim()) return null;
  let list: NodeListOf<Element>;
  try {
    list = doc.querySelectorAll(selector);
  } catch {
    return null;
  }
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (isElementVisiblyRendered(el, win)) {
      return el;
    }
  }
  return null;
}

function extractDataTourName(selector?: string | null): string | null {
  if (!selector) return null;
  const m = selector.match(/\[data-tour=["']([^"']+)["']\]/);
  return m ? m[1] : null;
}

function findBySemanticFingerprint(
  fp: TourTargetFingerprint,
  doc: Document,
  win: Window,
): ResolvedTourTarget | null {
  // Desktop ManageNav item when sidebar is collapsed into mobile Drawer (< 768px)
  if (fp.region === 'n') {
    const navEl = doc.querySelector('[data-tour="manage-nav"]');
    if (!navEl || !isElementVisiblyRendered(navEl, win)) {
      const mobileMenu = queryFirstVisible('[data-tour="mobile-nav-menu"]', doc, win);
      if (mobileMenu) {
        return {
          element: mobileMenu,
          strategy: 'equivalent',
          responsiveNote: `移动端管理菜单收纳在左上角「≡」中（目标：${fp.label}）`,
        };
      }
    }
  }

  const scopes: Element[] = [];
  const preferredRoot = getRegionRoot(fp.region, doc, win);
  if (preferredRoot) scopes.push(preferredRoot);
  if (preferredRoot !== doc.body && doc.body) scopes.push(doc.body);

  const primarySelector = getCandidateSelectorForKind(fp.kind);
  const fallbackSelectors = getCrossKindFallbackSelectors(fp.kind);
  const selectorBatches: { selector: string; matchKind: TourTargetKind }[] = [
    { selector: primarySelector, matchKind: fp.kind },
    ...fallbackSelectors.map(selector => ({ selector, matchKind: fp.kind })),
  ];

  for (const scope of scopes) {
    for (const batch of selectorBatches) {
      const candidates = Array.from(scope.querySelectorAll(batch.selector));
      const scored: { el: HTMLElement; score: number }[] = [];
      for (const node of candidates) {
        if (!isElementVisiblyRendered(node, win)) continue;
        // Try extracting label with requested kind first, then with node's natural kind
        let candLabel = extractSemanticLabel(node, batch.matchKind);
        if (!candLabel) {
          const natural = detectElementKindAndControl(node);
          candLabel = extractSemanticLabel(natural.control, natural.kind);
        }
        const score = scoreLabelMatch(fp.label, candLabel);
        if (score >= 70) {
          scored.push({ el: node, score });
        }
      }
      if (scored.length > 0) {
        const bestScore = Math.max(...scored.map(s => s.score));
        const topMatches = scored.filter(s => s.score >= bestScore - 4).map(s => s.el);
        const chosen = topMatches[Math.min(fp.index, topMatches.length - 1)] || topMatches[0];
        return {
          element: chosen,
          strategy: 'semantic',
        };
      }
    }
  }

  return null;
}

function inferLegacyFingerprintFromTitle(title?: string): TourTargetFingerprint | null {
  if (!title) return null;
  const quoted = title.match(/[「“"]([^」”"]{1,32})[」”"]/);
  if (!quoted) return null;
  const label = normalizeMatchText(quoted[1]);
  if (label.length < 2) return null;

  let kind: TourTargetKind = 'b';
  if (/^(填写|输入|编辑|选择|搜索)/.test(title)) kind = 'i';
  else if (/^(切换|打开标签)/.test(title)) kind = 't';
  else if (/^(勾选|开启|关闭|启用|停用)/.test(title)) kind = 's';

  return { kind, region: 'g', index: 0, label };
}

/**
 * Multi-tier cross-viewport element resolver.
 * 1. Exact CSS selector (picking first VISIBLE match, skipping hidden desktop/mobile twins)
 * 2. Built-in desktop-to-mobile equivalent anchor mapping (top-nav, manage-nav, manage-item-*)
 * 3. Recorded semantic fingerprint (~1|kind|region|index|label) — survives table <-> card switches
 * 4. Legacy title-quote fallback for tours recorded prior to semantic fingerprinting
 */
export function resolveTourTarget(
  step: { selector?: string; hint?: string; title?: string },
  doc: Document = document,
  win: Window = window,
): ResolvedTourTarget {
  // Tier 1: Exact selector (visible only)
  if (step.selector) {
    const exact = queryFirstVisible(step.selector, doc, win);
    if (exact) {
      return { element: exact, strategy: 'exact' };
    }
  }

  // Tier 2: Built-in cross-viewport equivalent mapping
  const dataTourName = extractDataTourName(step.selector);
  if (dataTourName) {
    const mapped = CROSS_VIEWPORT_EQUIVALENTS[dataTourName];
    if (mapped) {
      for (const fallbackSel of mapped.selectors) {
        const alt = queryFirstVisible(fallbackSel, doc, win);
        if (alt) {
          return {
            element: alt,
            strategy: 'equivalent',
            responsiveNote: mapped.note,
          };
        }
      }
    }
    if (dataTourName.startsWith('manage-item-')) {
      const mobileMenu = queryFirstVisible('[data-tour="mobile-nav-menu"]', doc, win);
      if (mobileMenu) {
        return {
          element: mobileMenu,
          strategy: 'equivalent',
          responsiveNote: '移动端管理模块收纳在左上角「≡」抽屉菜单中',
        };
      }
    }
  }

  // Tier 3: Semantic fingerprint encoded in hint (~1|...)
  const fp = decodeTargetFingerprint(step.hint);
  if (fp) {
    const found = findBySemanticFingerprint(fp, doc, win);
    if (found) return found;
  }

  // Tier 4: Legacy heuristic fallback from quoted label in title (e.g. "点击「新增公告」")
  if (step.selector && step.title) {
    const inferred = inferLegacyFingerprintFromTitle(step.title);
    if (inferred) {
      const found = findBySemanticFingerprint(inferred, doc, win);
      if (found) {
        return {
          element: found.element,
          strategy: 'title-fallback',
          responsiveNote: found.responsiveNote,
        };
      }
    }
  }

  return { element: null, strategy: 'none' };
}

function findScrollableAncestor(el: HTMLElement, axis: 'y' | 'x', win: Window): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== win.document.body && cur !== win.document.documentElement) {
    const cs = win.getComputedStyle(cur);
    const overflow = axis === 'y' ? cs.overflowY : cs.overflowX;
    const scrollable = overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
    const hasScrollRoom = axis === 'y'
      ? cur.scrollHeight > cur.clientHeight + 2
      : cur.scrollWidth > cur.clientWidth + 2;
    if (scrollable && hasScrollRoom) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Scroll ANY ancestor container ([data-manage-content], DialogContent, TableContainer, or window)
 * so the target sits cleanly inside the visible safe zone below sticky headers and above mobile cards.
 */
export function scrollTargetIntoSafeView(
  el: HTMLElement,
  opts: { headerHeight: number; bottomReserve: number; win?: Window },
): void {
  const win = opts.win || window;
  const vp = getSafeViewport(win);
  const inHeader = Boolean(el.closest('header.MuiAppBar-root'));
  if (inHeader) return;

  // Keep first-row demo records cleanly visible below table headers instead of sliding under sticky thead
  const tableContainer = el.closest('.MuiTableContainer-root') as HTMLElement | null;
  if (tableContainer && (el.getAttribute('data-tour')?.endsWith('-demo-row') || el.matches('tbody tr:first-child'))) {
    if (tableContainer.scrollTop > 0) tableContainer.scrollTop = 0;
  }

  // 1. Horizontal scroll inside overflowing tables / toolbars
  const hScroller = findScrollableAncestor(el, 'x', win);
  if (hScroller) {
    const cRect = hScroller.getBoundingClientRect();
    const tRect = el.getBoundingClientRect();
    if (tRect.left < cRect.left + 12 || tRect.right > cRect.right - 12) {
      const targetCenterInContainer = (tRect.left - cRect.left) + hScroller.scrollLeft + tRect.width / 2;
      hScroller.scrollLeft = Math.max(0, Math.round(targetCenterInContainer - hScroller.clientWidth / 2));
    }
  }

  // 2. Vertical scroll inside [data-manage-content] / DialogContent / or window
  const manageContent = el.closest('[data-manage-content]') as HTMLElement | null;
  if (manageContent && el === manageContent) {
    manageContent.scrollTop = 0;
    return;
  }

  const vScroller = findScrollableAncestor(el, 'y', win);
  const cur = el.getBoundingClientRect();

  if (vScroller) {
    const cRect = vScroller.getBoundingClientRect();
    const safeTop = Math.max(cRect.top + 12, opts.headerHeight + 12);
    const safeBottom = Math.min(cRect.bottom - 12, vp.height - opts.bottomReserve);
    if (cur.height >= (safeBottom - safeTop) * 0.72) {
      const delta = cur.top - safeTop;
      if (Math.abs(delta) > 4) {
        vScroller.scrollTop = Math.max(0, vScroller.scrollTop + delta);
      }
    } else if (cur.top < safeTop || cur.bottom > safeBottom) {
      const desiredTop = safeTop + Math.max(0, Math.min(Math.round((safeBottom - safeTop) * 0.2), safeBottom - safeTop - cur.height));
      vScroller.scrollTop = Math.max(0, vScroller.scrollTop + (cur.top - desiredTop));
    }
    return;
  }

  // Window vertical scroll
  const safeTop = opts.headerHeight + 12;
  const safeBottom = Math.max(safeTop + 80, vp.height - opts.bottomReserve);
  if (cur.height >= vp.height * 0.52) {
    const delta = cur.top - safeTop;
    if (Math.abs(delta) > 4) {
      win.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
    }
  } else if (cur.top < safeTop || cur.bottom > safeBottom) {
    const desiredTop = Math.max(safeTop, Math.min(Math.round(vp.height * 0.2), safeBottom - cur.height));
    win.scrollBy({ top: cur.top - desiredTop, behavior: 'instant' as ScrollBehavior });
  }
}
