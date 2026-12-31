import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const tourDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function loadTsModule(filename) {
  const source = fs.readFileSync(path.join(tourDir, filename), 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const fakeRequire = id => {
    if (id === './types') return loadTsModule('types.ts');
    throw new Error(`Unexpected require: ${id}`);
  };
  new Function('require', 'module', 'exports', transpiled)(fakeRequire, mod, mod.exports);
  return mod.exports;
}

const transfer = loadTsModule('tourTransfer.ts');

function mockElement({ tag = 'button', text = '', attrs = {}, parent = null } = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    textContent: text,
    classList: { contains: () => false },
    getAttribute: k => attrs[k] ?? null,
    parentElement: parent,
    closest(selector) {
      const selectors = selector.split(',').map(s => s.trim());
      let cur = el;
      while (cur) {
        for (const s of selectors) {
          if (s === 'button' && cur.tagName === 'BUTTON') return cur;
          if (s === 'input[type="submit"]' && cur.tagName === 'INPUT' && cur.getAttribute('type') === 'submit') return cur;
          if (s === '[role="button"]' && cur.getAttribute('role') === 'button') return cur;
          if (s === 'a[href]' && cur.tagName === 'A' && cur.getAttribute('href') !== null) return cur;
          if (s === '[data-tour="rd-submit"]' && cur.getAttribute('data-tour') === 'rd-submit') return cur;
          if (s === '[data-tour="si-submit"]' && cur.getAttribute('data-tour') === 'si-submit') return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
  };
  return el;
}

test('isDangerousSubmitElement intercepts write/submit/delete buttons and allows safe navigation', () => {
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '提交登记' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '删除' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '回退状态' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '保存' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '取样' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', attrs: { type: 'submit' }, text: '确认' })).dangerous, true);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'span', attrs: { 'data-tour': 'rd-submit' }, text: '确认' })).dangerous, true);

  // Safe controls remain clickable during follow-along recording
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '查询' })).dangerous, false);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '筛选' })).dangerous, false);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '查看统计' })).dangerous, false);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '编辑' })).dangerous, false);
  assert.equal(transfer.isDangerousSubmitElement(mockElement({ tag: 'button', text: '研发送样' })).dangerous, false);
});

test('export bundle round-trips through parseImportedTourJson and supports bare single chapter', () => {
  const bundle = transfer.buildExportBundle([
    {
      chapter_id: 'custom_qc',
      is_builtin: false,
      title: '质控样送样规范',
      tag: '自定义录制',
      description: '示例说明',
      require_perms: ['entry:sample'],
      include_in_auto_flow: true,
      is_enabled: true,
      sort_order: 205,
      steps: [
        { id: 's1', route: '/', selector: '[data-tour="home-card-sample"]', title: '① 首页卡片', body: '点研发送样' },
        { id: 's2', route: '/sample', selector: '[data-tour="rd-portal-search"]', title: '② 搜索', body: '搜实验室', pitfall: '别选错' },
      ],
    },
  ]);

  const parsed = transfer.parseImportedTourJson(JSON.stringify(bundle));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].chapterId, 'custom_qc');
  assert.equal(parsed[0].title, '质控样送样规范');
  assert.equal(parsed[0].steps.length, 2);
  assert.equal(parsed[0].steps[1].pitfall, '别选错');

  // Also accept bare single chapter JSON (friendly for AI-polished drafts)
  const bare = transfer.parseImportedTourJson(JSON.stringify({
    title: '单章润色版',
    steps: [{ route: '/', title: '第一步', body: '点击卡片' }],
  }));
  assert.equal(bare.length, 1);
  assert.equal(bare[0].title, '单章润色版');
  assert.equal(bare[0].steps[0].route, '/');

  // Invalid inputs produce clear Chinese errors
  assert.throws(() => transfer.parseImportedTourJson('{bad json'), /JSON/);
  assert.throws(() => transfer.parseImportedTourJson('{"title":"空步骤","steps":[]}'), /至少需要 1 个步骤/);
  assert.throws(() => transfer.parseImportedTourJson('{"title":"缺说明","steps":[{"route":"/","title":"A"}]}'), /缺少说明/);
});

test('formatRecordedStepCopy handles checkboxes, radios, anonymous inputs, and distinct sibling buttons', () => {
  assert.deepEqual(
    transfer.formatRecordedStepCopy('input', '', 'input', false, 'checkbox'),
    { title: '勾选复选框', body: '勾选或取消勾选对应行（可补充勾选用途）。' },
  );
  assert.equal(
    transfer.formatRecordedStepCopy('input', '记住我', 'input', false, 'checkbox').title,
    '勾选「记住我」',
  );
  assert.equal(
    transfer.formatRecordedStepCopy('input', 'input', 'input', false, 'text').title,
    '填写此输入框',
  );
  assert.equal(
    transfer.formatRecordedStepCopy('click', '删除选中', 'button', true).title,
    '点击「删除选中」',
  );
  // Distinct buttons inside the same container selector must NOT be deduplicated
  const prev = { id: '1', route: '/sample/53', selector: '[data-tour="rd-row-actions"]', title: '点击「添加行」', body: 'b' };
  assert.equal(transfer.isDuplicateRecordedStep(prev, '/sample/53', '[data-tour="rd-row-actions"]', '点击「删除选中」'), false);
  assert.equal(transfer.isDuplicateRecordedStep(prev, '/sample/53', '[data-tour="rd-row-actions"]', '点击「添加行」'), true);
});
