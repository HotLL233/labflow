import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./squirclePath.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext },
}).outputText;
const {
  NEUTRAL_CARD_BORDER_ACCENT,
  buildFigmaSquirclePath,
  compositeOverWhite,
  mixOpaqueColor,
  parseColorToRgb,
  parseColorToRgba,
  parseCssLinearGradient,
  computeSvgGradientLine,
  toRgba,
} = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

const parseNumbers = (d) =>
  (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);

test('buildFigmaSquirclePath(320, 202.42, 12, 0.6, 0) matches Figma/lisse control points', () => {
  const d = buildFigmaSquirclePath(320, 202.42, 12, 0.6, 0);
  assert.ok(d.startsWith('M 19.2 0 L 300.8 0'));
  assert.ok(d.includes('A 12 12 0 0 1'));
  assert.ok(d.includes('C 0 12.4794 0 9.1191 1.3079 6.5521'), d);
  assert.ok(d.includes('A 12 12 0 0 1 6.5521 1.3079'), d);
  assert.ok(d.includes('C 9.1191 0 12.4794 0 19.2 0 Z'), d);
});

test('inset 0.75 produces concentric r=11.25 centerline inside [0.75..319.25] x [0.75..201.67]', () => {
  const d = buildFigmaSquirclePath(320, 202.42, 12, 0.6, 0.75);
  assert.ok(d.includes('A 11.25 11.25 0 0 1'));
  assert.ok(d.startsWith('M 18.75 0.75 L 301.25 0.75'), d);
  const stripped = d.replace(/A 11\.25 11\.25 0 0 1/g, 'A');
  assert.ok(!stripped.includes(' 0 '), 'centerline coordinates should stay inset from 0');
  assert.ok(d.match(/L 319\.25 /), d);
  assert.ok(d.includes(' 201.67 '), d);
  for (const cmd of stripped.split(/[MLCAZ]/).slice(1)) {
    const nums = parseNumbers(cmd);
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = nums[i];
      const y = nums[i + 1];
      assert.ok(x >= 0.7499 && x <= 319.2501, `x out of bounds: ${x}`);
      assert.ok(y >= 0.7499 && y <= 201.6701, `y out of bounds: ${y}`);
    }
  }
});

test('LoginPage r=16 with inset 0.75 produces concentric r=15.25 centerline inside [0.75..319.25] x [0.75..326.73]', () => {
  const d = buildFigmaSquirclePath(320, 327.48, 16, 0.6, 0.75);
  assert.ok(d.includes('A 15.25 15.25 0 0 1'), d);
  assert.ok(d.startsWith('M 25.15 0.75 L 294.85 0.75'), d);
  const stripped = d.replace(/A 15\.25 15\.25 0 0 1/g, 'A');
  for (const cmd of stripped.split(/[MLCAZ]/).slice(1)) {
    const nums = parseNumbers(cmd);
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = nums[i];
      const y = nums[i + 1];
      assert.ok(x >= 0.7499 && x <= 319.2501, `x out of bounds: ${x}`);
      assert.ok(y >= 0.7499 && y <= 326.7301, `y out of bounds: ${y}`);
    }
  }
});

test('outset -3 expands outward by 3px with concentric r=15', () => {
  const d = buildFigmaSquirclePath(320, 202.42, 12, 0.6, -3);
  assert.ok(d.includes('A 15 15 0 0 1'));
  assert.ok(d.startsWith('M 21 -3 L 299 -3'), d);
  assert.ok(d.includes('L 323 '), d);
  assert.ok(d.includes(' 205.42 '), d);
});

test('buildFigmaSquirclePath handles degenerate and tiny dimensions safely', () => {
  assert.equal(buildFigmaSquirclePath(0, 100, 12, 0.6, 0), '');
  assert.equal(buildFigmaSquirclePath(100, -5, 12, 0.6, 0), '');
  const tiny = buildFigmaSquirclePath(30, 30, 12, 0.6, 0);
  assert.ok(tiny.startsWith('M 15 0 L 15 0'), tiny);
  const circular = buildFigmaSquirclePath(100, 80, 12, 0, 0);
  assert.ok(!circular.includes('C '));
  assert.ok(circular.includes('A 12 12 0 0 1'));
});

test('parseColorToRgba and compositeOverWhite keep SVG gradient fills opaque', () => {
  const parsed = parseColorToRgba('#1b5e201a');
  assert.ok(parsed);
  assert.equal(parsed[0], 27);
  assert.equal(parsed[1], 94);
  assert.equal(parsed[2], 32);
  assert.ok(Math.abs(parsed[3] - 0x1a / 255) < 1e-6);
  const composited = compositeOverWhite('#1b5e201a');
  assert.equal(composited, '#e8efe8');
  assert.match(composited, /^#[0-9a-f]{6}$/);
  assert.equal(compositeOverWhite('#ffffff'), '#ffffff');
});

test('mixOpaqueColor returns exact 55% opaque sRGB hexes for all home and remaining cards', () => {
  // HomePage 4 cards
  assert.equal(mixOpaqueColor('#9A3412', '#FFF3E0', 0.55), '#c78a6f');
  assert.equal(mixOpaqueColor('#283593', '#E8EAF6', 0.55), '#7e86c0');
  assert.equal(mixOpaqueColor('#1B5E20', '#E8F5E9', 0.55), '#77a27a');
  assert.equal(mixOpaqueColor('#ED6C02', '#FFF8E1', 0.55), '#f5ab66');
  // Remaining 5 cards
  assert.equal(mixOpaqueColor('#1b5e20', '#ffffff', 0.55), '#82a684');
  assert.equal(mixOpaqueColor('#1565c0', '#ffffff', 0.55), '#7eaadc');
  assert.equal(mixOpaqueColor('#616161', '#ffffff', 0.55), '#a8a8a8');
  assert.equal(mixOpaqueColor(NEUTRAL_CARD_BORDER_ACCENT, '#ffffff', 0.55), '#e2e8ef');
  // Never emits alpha even if input has alpha
  assert.match(mixOpaqueColor('#9A3412ff', 'rgba(255, 243, 224, 0.5)', 0.55), /^#[0-9a-f]{6}$/);
  assert.deepEqual(parseColorToRgb('#fff'), [255, 255, 255]);
  assert.equal(toRgba('#9A3412', 0.14), 'rgba(154, 52, 18, 0.14)');
});

test('parseCssLinearGradient and computeSvgGradientLine parse 145deg and rgb stops', () => {
  const g1 = parseCssLinearGradient('linear-gradient(145deg,#fff8e1,#ffecb3)');
  assert.ok(g1);
  assert.equal(g1.angleDeg, 145);
  assert.deepEqual(g1.stops, [
    { color: '#fff8e1', offset: '0%' },
    { color: '#ffecb3', offset: '100%' },
  ]);

  const g2 = parseCssLinearGradient('linear-gradient(to bottom right, rgba(255, 243, 224, 0.9) 10%, rgb(255, 224, 178) 90%)');
  assert.ok(g2);
  assert.equal(g2.angleDeg, 135);
  assert.equal(g2.stops[0].color, 'rgba(255, 243, 224, 0.9)');
  assert.equal(g2.stops[0].offset, '10%');
  assert.equal(g2.stops[1].color, 'rgb(255, 224, 178)');
  assert.equal(g2.stops[1].offset, '90%');

  const line = computeSvgGradientLine(320, 202.42, 145);
  assert.ok(Math.abs(line.x1 - 59.81) < 0.02, JSON.stringify(line));
  assert.ok(Math.abs(line.y1 - -41.88) < 0.02, JSON.stringify(line));
  assert.ok(Math.abs(line.x2 - 260.19) < 0.02, JSON.stringify(line));
  assert.ok(Math.abs(line.y2 - 244.3) < 0.02, JSON.stringify(line));

  assert.equal(parseCssLinearGradient('#ffffff'), null);
});
