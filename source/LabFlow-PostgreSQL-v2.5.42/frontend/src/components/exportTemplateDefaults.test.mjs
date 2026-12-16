import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const sourcePath = fileURLToPath(new URL('./exportTemplateDefaults.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  fileName: sourcePath,
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;

const mod = { exports: {} };
new Function('exports', 'module', compiled)(mod.exports, mod);
const { normalizeTemplate } = mod.exports;

test('normalizeTemplate replaces legacy swapped/mislabeled headers while preserving valid custom labels', () => {
  const normalized = normalizeTemplate('export_template_workload', {
    file_name: 'custom_{s}_{e}',
    sheets: {
      sheet2: {
        columns: {
          project_name: { label: '检测人', width: 22 },
          daily_total: { label: '按天数量总计', width: 15 },
          instrument: { label: '自定义仪器列', width: 18 },
        },
      },
      sheet4: {
        columns: {
          total_qty: { label: '实验室总检测量', width: 16 },
        },
      },
      sheet6: {
        columns: {
          user_name: { label: '项目', width: 14 },
        },
      },
    },
  });

  assert.equal(normalized.sheets.sheet2.columns.project_name.label, '项目');
  assert.equal(normalized.sheets.sheet2.columns.daily_total.label, '当日总数量（全部仪器）');
  assert.equal(normalized.sheets.sheet2.columns.instrument.label, '自定义仪器列');
  assert.equal(normalized.sheets.sheet4.columns.total_qty.label, '数量总计');
  assert.equal(normalized.sheets.sheet6.columns.user_name.label, '检测人');

  const rdNormalized = normalizeTemplate('export_template_rd', {
    sheets: {
      sheet2: { columns: { daily_total: { label: '按天数量总计' } } },
      sheet4: { columns: { total_qty: { label: '实验室总检测量' } } },
    },
  });
  assert.equal(rdNormalized.sheets.sheet2.columns.daily_total.label, '当日总数量（全部仪器）');
  assert.equal(rdNormalized.sheets.sheet4.columns.total_qty.label, '数量总计');
});
