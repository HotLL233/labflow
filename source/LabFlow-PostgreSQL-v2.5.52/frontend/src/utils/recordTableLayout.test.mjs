import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./recordTableLayout.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { computeRecordColumnWidths, compactRecordHeaderLabel } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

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
