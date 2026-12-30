import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const tourDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function loadTourTarget() {
  const source = fs.readFileSync(path.join(tourDir, 'tourTarget.ts'), 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(() => { throw new Error('Unexpected require'); }, mod, mod.exports);
  return mod.exports;
}

const targetMod = loadTourTarget();
const {
  encodeTargetFingerprint,
  decodeTargetFingerprint,
  isFingerprintHint,
  describeTargetFingerprint,
  stripDynamicCountSuffix,
  buildCrossScreenSelector,
  resolveTourTarget,
} = targetMod;

// Minimal mock DOM Element implementing the subset of APIs used by tourTarget.ts
class MockElement {
  constructor(tagName, opts = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...(opts.attrs || {}) };
    this.classList = new Set(opts.classes || []);
    this.styleMap = {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      ...(opts.style || {}),
    };
    this.rect = opts.rect || { top: 100, left: 20, right: 140, bottom: 136, width: 120, height: 36 };
    this._text = opts.text || '';
    this.children = [];
    this.parentElement = null;
    this.isConnected = opts.isConnected !== false;
    for (const child of opts.children || []) {
      this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map(c => c.textContent)].filter(Boolean).join(' ');
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  cloneNode() {
    return new MockElement(this.tagName, {
      attrs: this.attrs,
      classes: [...this.classList],
      style: this.styleMap,
      rect: this.rect,
      text: this._text,
      children: this.children.map(c => c.cloneNode(true)),
    });
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    this.parentElement = null;
  }

  matches(selectorList) {
    return selectorList.split(',').some(raw => matchSingleSelector(this, raw.trim()));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const out = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selectorList)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function matchSingleSelector(el, sel) {
  if (!sel) return false;
  // Support descendant combinator minimally (for table > tbody > ... return false on cards)
  if (sel.includes('>') || sel.includes(' ')) {
    const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
    if (!matchSimplePart(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur) {
        if (matchSimplePart(cur, parts[i])) {
          matched = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!matched) return false;
    }
    return true;
  }
  return matchSimplePart(el, sel);
}

function matchSimplePart(el, part) {
  let rem = part;
  // Strip :not([type="hidden"])
  if (rem.includes(':not([type="hidden"])')) {
    if (el.getAttribute('type') === 'hidden') return false;
    rem = rem.replace(':not([type="hidden"])', '');
  }
  // Support :nth-of-type(N) strictly so mismatched desktop paths fail exact matching
  const nthMatch = rem.match(/:nth-of-type\((\d+)\)/);
  if (nthMatch) {
    const wanted = Number.parseInt(nthMatch[1], 10);
    if (!el.parentElement) return false;
    const sameTag = el.parentElement.children.filter(c => c.tagName === el.tagName);
    if (sameTag.indexOf(el) + 1 !== wanted) return false;
    rem = rem.replace(/:nth-of-type\(\d+\)/, '');
  }
  const tagMatch = rem.match(/^([a-zA-Z0-9]+)/);
  if (tagMatch && el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
  const classMatches = [...rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const m of classMatches) {
    if (!el.classList.has(m[1])) return false;
  }
  const idMatch = rem.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch && el.getAttribute('id') !== idMatch[1]) return false;
  const attrMatches = [...rem.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/g)];
  for (const m of attrMatches) {
    if (m[2] !== undefined) {
      if (el.getAttribute(m[1]) !== m[2]) return false;
    } else if (!el.hasAttribute(m[1])) {
      return false;
    }
  }
  return true;
}

function makeMockEnv(bodyChildren, vp = { width: 390, height: 844 }) {
  const body = new MockElement('body', { children: bodyChildren });
  const doc = {
    body,
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
  };
  const win = {
    innerWidth: vp.width,
    innerHeight: vp.height,
    visualViewport: { width: vp.width, height: vp.height, offsetTop: 0, offsetLeft: 0 },
    document: doc,
    getComputedStyle: el => el.styleMap,
  };
  globalThis.Element = MockElement;
  return { doc, win, body };
}

test('fingerprint encode/decode roundtrip respects 80-char backend cap', () => {
  const fp = { kind: 'b', region: 'mc', index: 2, label: '编辑' };
  const encoded = encodeTargetFingerprint(fp);
  assert.equal(encoded, '~1|b|mc|2|编辑');
  assert.equal(isFingerprintHint(encoded), true);
  assert.deepEqual(decodeTargetFingerprint(encoded), fp);
  assert.equal(describeTargetFingerprint(fp), '按钮「编辑」');

  const longFp = {
    kind: 'i',
    region: 'd',
    index: 0,
    label: '这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的输入框标题名称超过八十个字符测试',
  };
  const clipped = encodeTargetFingerprint(longFp);
  assert.ok(clipped && clipped.length <= 80, `encoded hint length ${clipped?.length} must be <= 80`);
  assert.ok(decodeTargetFingerprint(clipped)?.label.length > 20);
});

test('stripDynamicCountSuffix normalizes count chips and cooldown labels', () => {
  assert.equal(stripDynamicCountSuffix('全部 (12)'), '全部');
  assert.equal(stripDynamicCountSuffix('已启用(3)'), '已启用');
  assert.equal(stripDynamicCountSuffix('完成检测 (3s)'), '完成检测');
  assert.equal(stripDynamicCountSuffix('管理 · 主数据（8 项）'), '管理 · 主数据');
});

test('resolveTourTarget skips hidden desktop twin and selects visible mobile twin with same data-tour', () => {
  const desktopRow = new MockElement('tbody', {
    attrs: { 'data-tour': 'si-demo-row' },
    style: { display: 'none' },
    rect: { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 },
  });
  const mobileCard = new MockElement('div', {
    attrs: { 'data-tour': 'si-demo-row' },
    classes: ['MuiCard-root'],
    rect: { top: 200, left: 12, right: 378, bottom: 420, width: 366, height: 220 },
  });
  const { doc, win } = makeMockEnv([desktopRow, mobileCard]);
  const res = resolveTourTarget({ selector: '[data-tour="si-demo-row"]' }, doc, win);
  assert.equal(res.strategy, 'exact');
  assert.equal(res.element, mobileCard);
});

test('resolveTourTarget rejects off-screen keepMounted mobile Drawer and redirects manage-nav/manage-item to hamburger', () => {
  const closedDrawer = new MockElement('div', {
    classes: ['MuiDrawer-paper'],
    style: { position: 'fixed' },
    rect: { top: 0, left: -260, right: -10, bottom: 844, width: 250, height: 844 },
    children: [
      new MockElement('div', {
        attrs: { 'data-tour': 'manage-item-projects' },
        rect: { top: 80, left: -240, right: -20, bottom: 116, width: 220, height: 36 },
        text: '研发项目',
      }),
    ],
  });
  const hamburger = new MockElement('button', {
    attrs: { 'data-tour': 'mobile-nav-menu', 'aria-label': '管理导航' },
    rect: { top: 10, left: 12, right: 52, bottom: 50, width: 40, height: 40 },
  });
  const { doc, win } = makeMockEnv([closedDrawer, hamburger]);

  const res = resolveTourTarget({ selector: '[data-tour="manage-item-projects"]' }, doc, win);
  assert.equal(res.strategy, 'equivalent');
  assert.equal(res.element, hamburger);
  assert.ok(res.responsiveNote);

  const navRes = resolveTourTarget({ selector: '[data-tour="top-nav"]' }, doc, win);
  assert.equal(navRes.strategy, 'equivalent');
  assert.equal(navRes.element, hamburger);
});

test('desktop-recorded table action button and count chip automatically match mobile card view via semantic fingerprint', () => {
  const card1Edit = new MockElement('button', { text: '编辑', rect: { top: 280, left: 200, right: 260, bottom: 312, width: 60, height: 32 } });
  const card2Edit = new MockElement('button', { text: '编辑', rect: { top: 520, left: 200, right: 260, bottom: 552, width: 60, height: 32 } });
  const chipAll = new MockElement('div', { classes: ['MuiChip-root'], text: '全部 (9)', rect: { top: 140, left: 16, right: 92, bottom: 168, width: 76, height: 28 } });
  const titleControl = new MockElement('div', {
    classes: ['MuiFormControl-root'],
    rect: { top: 200, left: 16, right: 374, bottom: 240, width: 358, height: 40 },
    children: [
      new MockElement('label', { classes: ['MuiFormLabel-root'], text: '公告标题 *' }),
      new MockElement('input', { attrs: { type: 'text' } }),
    ],
  });
  const manageContent = new MockElement('div', {
    attrs: { 'data-manage-content': '' },
    children: [chipAll, titleControl, card1Edit, card2Edit],
  });
  const { doc, win } = makeMockEnv([manageContent]);

  // Recorded on desktop table row #2 (`table > tbody > tr:nth-of-type(2) > td > button`)
  const editRes = resolveTourTarget({
    selector: '[data-manage-content] > div > table > tbody > tr:nth-of-type(2) > td > button',
    hint: encodeTargetFingerprint({ kind: 'b', region: 'mc', index: 1, label: '编辑' }),
  }, doc, win);
  assert.equal(editRes.strategy, 'semantic');
  assert.equal(editRes.element, card2Edit);

  // Recorded when count was 1 (`全部 (1)`), replayed when count is 9 (`全部 (9)`)
  const chipRes = resolveTourTarget({
    selector: '[data-manage-content] > div > div:nth-of-type(99)',
    hint: encodeTargetFingerprint({ kind: 'c', region: 'mc', index: 0, label: '全部 (1)' }),
  }, doc, win);
  assert.equal(chipRes.strategy, 'semantic');
  assert.equal(chipRes.element, chipAll);

  // Recorded MUI TextField without name/id attribute
  const inputRes = resolveTourTarget({
    selector: 'div > div:nth-of-type(7) > input',
    hint: encodeTargetFingerprint({ kind: 'i', region: 'mc', index: 0, label: '公告标题' }),
  }, doc, win);
  assert.equal(inputRes.strategy, 'semantic');
  assert.equal(inputRes.element, titleControl);
});

test('legacy recorded step without semantic hint still matches via quoted title fallback', () => {
  const addBtn = new MockElement('button', { text: '新增公告', rect: { top: 80, left: 260, right: 360, bottom: 116, width: 100, height: 36 } });
  const { doc, win } = makeMockEnv([new MockElement('main', { children: [addBtn] })]);

  const res = resolveTourTarget({
    selector: 'main > div:nth-of-type(99) > button',
    title: '点击「新增公告」',
  }, doc, win);
  assert.equal(res.strategy, 'title-fallback');
  assert.equal(res.element, addBtn);
});

test('buildCrossScreenSelector does not let broad data-tour container hijack inner button click', () => {
  const sampleBtn = new MockElement('button', { rect: { top: 260, left: 300, right: 360, bottom: 292, width: 60, height: 32 } });
  const spanInside = new MockElement('span', { text: '取样' });
  sampleBtn.appendChild(spanInside);
  const recordList = new MockElement('div', {
    attrs: { 'data-tour': 'si-record-list' },
    children: [sampleBtn],
  });
  const { doc, win } = makeMockEnv([new MockElement('main', { children: [recordList] })], { width: 1280, height: 800 });

  const built = buildCrossScreenSelector(spanInside, doc, win);
  assert.notEqual(built.selector, '[data-tour="si-record-list"]');
  assert.equal(built.targetEl, sampleBtn);
  assert.equal(built.isStable, true);
  assert.equal(built.encodedHint, '~1|b|m|0|取样');
});
