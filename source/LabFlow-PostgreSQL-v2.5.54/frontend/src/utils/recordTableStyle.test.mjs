import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./recordTableStyle.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const {
  DEFAULT_RECORD_TABLE_STYLE,
  normalizeRecordTableStyle,
  personalStyleKey,
  personalLayoutKey,
  loadDeviceLayoutMode,
  saveDeviceLayoutMode,
  clearDeviceLayoutMode,
  stripDeviceOnlyFields,
} = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

function installMemoryStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    clear: () => map.clear(),
  };
  return map;
}

test('stripDeviceOnlyFields resets layout.mode to auto while preserving user style preferences', () => {
  const customized = normalizeRecordTableStyle({
    ...DEFAULT_RECORD_TABLE_STYLE,
    layout: { mode: 'card' },
    columns: { batch_no: { width: 180, color: '#123456' } },
    header: { ...DEFAULT_RECORD_TABLE_STYLE.header, bgColor: '#eef2f6' },
  });
  assert.equal(customized.layout.mode, 'card');
  const cloudCopy = stripDeviceOnlyFields(customized);
  assert.equal(cloudCopy.layout.mode, 'auto');
  assert.equal(cloudCopy.columns.batch_no.width, 180);
  assert.equal(cloudCopy.columns.batch_no.color, '#123456');
  assert.equal(cloudCopy.header.bgColor, '#eef2f6');
  // Must not mutate the original spec
  assert.equal(customized.layout.mode, 'card');
});

test('device layout mode keys remain distinct from cloud style keys and isolate per user/module', () => {
  installMemoryStorage();
  const styleKey = personalStyleKey('rd_records', 42);
  const rdKey = personalLayoutKey('rd_records', 42);
  const otherUserKey = personalLayoutKey('rd_records', 99);
  const siKey = personalLayoutKey('sample_info', 42);

  assert.notEqual(styleKey, rdKey);
  assert.notEqual(rdKey, otherUserKey);
  assert.notEqual(rdKey, siKey);

  assert.equal(loadDeviceLayoutMode(rdKey), null);
  saveDeviceLayoutMode(rdKey, 'table');
  saveDeviceLayoutMode(otherUserKey, 'card');
  assert.equal(loadDeviceLayoutMode(rdKey), 'table');
  assert.equal(loadDeviceLayoutMode(otherUserKey), 'card');
  assert.equal(loadDeviceLayoutMode(siKey), null);

  clearDeviceLayoutMode(rdKey);
  assert.equal(loadDeviceLayoutMode(rdKey), null);
  assert.equal(loadDeviceLayoutMode(otherUserKey), 'card');

  // Invalid stored values must fall back to null
  localStorage.setItem(rdKey, 'invalid');
  assert.equal(loadDeviceLayoutMode(rdKey), null);
});
