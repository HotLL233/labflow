import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./recordTableLayout.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { computeRecordColumnWidths, compactRecordHeaderLabel, resolveRecordHeaderLabel, formatCompactRecordTime, splitCompactRecordTime } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

test('all record columns fit the container even with custom and fixed widths', () => {
  const columns = [
    { key: '_select', header: '', fixed: 50, getValue: () => '' },
    ...Array.from({ length: 18 }, (_, index) => ({
      key: `field${index}`, header: `字段${index}`, widthMode: 'custom', width: 120,
      getValue: () => '长文本内容',
    })),
    { key: '_action', header: '操作', fixed: 150, getValue: () => '' },
  ];
  const widths = computeRecordColumnWidths([{}], columns, { containerWidth: 960 });
  assert.equal(Object.values(widths).reduce((sum, value) => sum + value.px, 0), 960);
  assert.ok(Object.values(widths).every(value => value.px > 0));
});

test('compactRecordHeaderLabel strips long parenthetical hints and keeps short qualifiers', () => {
  const cases = [
    ['注意事项（理化检测样品标注大致含量）', '注意事项'],
    ['样品批号(无批号时，可填写物质名称）', '样品批号'],
    ['检测内容（简写，具体上传附件）', '检测内容'],
    ['备注(高含量元素、稀释倍数、酸碱性、有机物含量等)', '备注'],
    ['氟离子含量（不含则填0）', '氟离子含量'],
    ['备注（存储条件、溶剂等）', '备注'],
    ['检测项目（其他）', '检测项目（其他）'],
    ['（仅说明文字没有主名称）', '（仅说明文字没有主名称）'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(compactRecordHeaderLabel(input), expected, input);
  }
});

test('20-column table protects action column width while fitting 1175px with zero overflow', () => {
  const columns = [
    ...Array.from({ length: 19 }, (_, index) => ({
      key: `col${index}`,
      header: index === 0 ? '备注(高含量元素、稀释倍数、酸碱性、有机物含量等)' : `字段${index}`,
      widthMode: 'auto',
      getValue: () => '示例长文本内容',
    })),
    { key: '_action', header: '操作', dataType: 'action', fixed: 104, getValue: () => '' },
  ];
  const widths = computeRecordColumnWidths([{}], columns, { containerWidth: 1175 });
  assert.equal(Object.values(widths).reduce((sum, value) => sum + value.px, 0), 1175);
  assert.ok(Object.values(widths).every(value => value.px > 0));
  assert.ok(widths._action.px >= 92, `expected _action >= 92, got ${widths._action.px}`);
});

test('dense 13-column 1200px table protects seq_no, status, and action widths with exact sum', () => {
  const columns = [
    { key: 'seq_no', header: '序号', dataType: 'number', minWidth: 58, getValue: () => '#1409' },
    { key: 'status', header: '状态', dataType: 'select', minWidth: 68, maxWidth: 128, getValue: () => '待取样  ' },
    ...Array.from({ length: 10 }, (_, index) => ({
      key: `col${index}`,
      header: `字段${index}`,
      widthMode: 'auto',
      getValue: () => '示例长文本内容',
    })),
    { key: '_action', header: '操作', dataType: 'action', fixed: 104, getValue: () => '' },
  ];
  const widths = computeRecordColumnWidths([{}], columns, { containerWidth: 1200 });
  assert.equal(Object.values(widths).reduce((sum, value) => sum + value.px, 0), 1200);
  assert.ok(widths.seq_no.px >= 58, `expected seq_no >= 58, got ${widths.seq_no.px}`);
  assert.ok(widths.status.px >= 68, `expected status >= 68, got ${widths.status.px}`);
  assert.ok(widths._action.px >= 92, `expected _action >= 92, got ${widths._action.px}`);
});

test('resolveRecordHeaderLabel prefers custom alias and falls back to compacted label', () => {
  assert.equal(resolveRecordHeaderLabel('MS检测仪器（请按实际选择）', { headerLabel: '  仪器  ' }), '仪器');
  assert.equal(resolveRecordHeaderLabel('MS检测仪器（请按实际选择）', { headerLabel: '   ' }), 'MS检测仪器');
  assert.equal(resolveRecordHeaderLabel('MS检测仪器（请按实际选择）'), 'MS检测仪器');
});

test('formatCompactRecordTime extracts MM-DD HH:mm with full timestamp tooltip and respects custom formatter', () => {
  assert.deepEqual(formatCompactRecordTime('2026-12-29T14:35:41'), { compact: '12-29 14:35', full: '2026-12-29 14:35:41' });
  assert.deepEqual(formatCompactRecordTime('2026-12-29'), { compact: '12-29', full: '2026-12-29' });
  assert.deepEqual(formatCompactRecordTime(''), { compact: '-', full: '' });
  assert.deepEqual(
    formatCompactRecordTime('2026-12-29T14:35:41', 'yyyy/MM/dd', () => '2026/12/29'),
    { compact: '2026/12/29', full: '2026-12-29 14:35:41' },
  );
  assert.deepEqual(
    formatCompactRecordTime('2026-12-21T15:44:13', 'MM/dd HH:mm:ss', () => '12/21 15:44:13', true),
    { compact: '12/21 15:44', full: '2026-12-21 15:44:13' },
  );
  assert.deepEqual(
    formatCompactRecordTime('2026-12-21T16:34:31', 'MM/dd HH:mm', () => '12/21 16:34', true),
    { compact: '12/21 16:34', full: '2026-12-21 16:34:31' },
  );
});

test('splitCompactRecordTime splits date and time parts cleanly for two-line merged cells', () => {
  assert.deepEqual(splitCompactRecordTime('12/21 16:34'), ['12/21', '16:34']);
  assert.deepEqual(splitCompactRecordTime('12-21 09:05'), ['12-21', '09:05']);
  assert.equal(splitCompactRecordTime('12/21'), null);
});
