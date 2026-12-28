import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Load pure TypeScript modules (`types.ts` and `chapters.ts`) via in-memory transpile
// matching existing `.test.mjs` conventions without external runtime loaders.
const tourDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function loadTsModule(filename, extraExports = {}) {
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
    if (extraExports[id]) return extraExports[id];
    if (id === './types') return loadTsModule('types.ts');
    throw new Error(`Unexpected require in tour test: ${id}`);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(fakeRequire, mod, mod.exports);
  return mod.exports;
}

const typesMod = loadTsModule('types.ts');
const chaptersMod = loadTsModule('chapters.ts', { './types': typesMod });

const {
  isPublicAccountUser,
  isTourAdminUser,
  mergeTourChapters,
  filterVisibleTourChapters,
  computeDefaultFlowIds,
  chapterToSnapshotDto,
} = typesMod;
const { TOUR_CHAPTERS } = chaptersMod;

const makePerm = perms => key => perms.includes('*') || perms.includes(key);

test('built-in tour covers all 12 chapters and unique chapter/step ids', () => {
  assert.equal(TOUR_CHAPTERS.length, 12);
  const ids = new Set(TOUR_CHAPTERS.map(c => c.id));
  assert.equal(ids.size, 12);
  for (const ch of TOUR_CHAPTERS) {
    assert.ok(ch.steps.length > 0, `chapter ${ch.id} should have steps`);
    const stepIds = new Set(ch.steps.map(s => s.id));
    assert.equal(stepIds.size, ch.steps.length, `chapter ${ch.id} has duplicate step ids`);
  }
});

test('public account detection and permission filtering prevent unauthorized steps', () => {
  const rdSender = {
    id: 10,
    username: 'rd01',
    is_admin: false,
    is_system_admin: false,
    permissions: ['entry:sample', 'stats:portal:rd'],
    role_identity_keys: ['rd_sender'],
  };
  assert.equal(isPublicAccountUser(rdSender), false);
  assert.equal(isTourAdminUser(rdSender), false);

  const merged = mergeTourChapters(TOUR_CHAPTERS, [], {});
  const visible = filterVisibleTourChapters(merged, rdSender, makePerm(rdSender.permissions));
  const visibleIds = visible.map(c => c.id);
  assert.ok(visibleIds.includes('common'));
  assert.ok(visibleIds.includes('rd_entry_fill'));
  assert.ok(visibleIds.includes('rd_records_flow'));
  assert.ok(visibleIds.includes('stats'));
  assert.ok(!visibleIds.includes('analysis_entry_fill'));
  assert.ok(!visibleIds.includes('manage_master'));

  // Stats chapter for RD-only user must ONLY contain /sample/stats (never /stats or /sample-info/stats)
  const statsChapter = visible.find(c => c.id === 'stats');
  assert.deepEqual(statsChapter.steps.map(s => s.route), ['/sample/stats']);

  // Analysis public account gets public-account picker steps and is flagged public (never auto-popup)
  const analysisPub = {
    id: 20,
    username: 'pub_ana',
    is_admin: false,
    is_analysis_public_account: true,
    permissions: ['entry:workload', 'entry:sample-info'],
    role_identity_keys: ['analyst'],
  };
  assert.equal(isPublicAccountUser(analysisPub), true);
  const pubVisible = filterVisibleTourChapters(merged, analysisPub, makePerm(analysisPub.permissions));
  const wlCh = pubVisible.find(c => c.id === 'analysis_entry_fill');
  assert.equal(wlCh.steps[0].id, 'wl-picker');
  const siCh = pubVisible.find(c => c.id === 'si_entry_fill');
  assert.equal(siCh.steps[0].id, 'si-picker');
});

test('Plan A merge overrides edited built-in chapters and appends custom recorded chapters', () => {
  const serverChapters = [
    {
      chapter_id: 'common',
      is_builtin: true,
      title: '通用入门（自定义版）',
      tag: '基础操作',
      description: '已定制说明',
      require_perms: [],
      steps: [
        { id: 'c1', route: '/', selector: '[data-tour="top-nav"]', title: '定制导航', body: '定制文案' },
      ],
      include_in_auto_flow: true,
      is_enabled: true,
      sort_order: 10,
      revision_no: 2,
      revision_count: 2,
      updated_by: 'admin',
      updated_at: '2026-12-28 13:20:00',
    },
    {
      chapter_id: 'custom_mass_sop',
      is_builtin: false,
      title: '质谱登记专项规范',
      tag: '自定义录制',
      description: '管理员录制',
      require_perms: ['entry:sample-info'],
      steps: [
        { id: 'm1', route: ':sampleInfoEntry', selector: '[data-tour="si-form-grid"]', title: '填质谱', body: '说明' },
      ],
      include_in_auto_flow: true,
      is_enabled: true,
      sort_order: 200,
      revision_no: 1,
      revision_count: 0,
      updated_by: 'admin',
      updated_at: '2026-12-28 13:21:00',
    },
    {
      chapter_id: 'custom_disabled',
      is_builtin: false,
      title: '已停用草稿',
      tag: '自定义录制',
      description: '停用状态',
      require_perms: [],
      steps: [{ id: 'd1', route: '/', title: '草稿步', body: '说明' }],
      include_in_auto_flow: false,
      is_enabled: false,
      sort_order: 210,
      revision_no: 1,
      revision_count: 0,
      updated_by: 'admin',
      updated_at: '2026-12-28 13:22:00',
    },
  ];

  const merged = mergeTourChapters(TOUR_CHAPTERS, serverChapters, { common: 2 });
  assert.equal(merged.length, TOUR_CHAPTERS.length + 2);

  const common = merged.find(c => c.id === 'common');
  assert.equal(common.isBuiltin, true);
  assert.equal(common.customized, true);
  assert.equal(common.title, '通用入门（自定义版）');
  assert.equal(common.revisionNo, 2);
  assert.equal(common.revisionCount, 2);
  assert.ok(common.factoryChapter, 'factoryChapter retained for v0 backup and reset');

  // Factory snapshot retains original built-in steps
  const baseline = chapterToSnapshotDto(common.factoryChapter, true);
  assert.equal(baseline.title, '通用入门');
  assert.equal(baseline.steps.length, 5);

  // Regular user sees custom_mass_sop (enabled) and does NOT see custom_disabled
  const siUser = { id: 30, username: 'si01', is_admin: false, permissions: ['entry:sample-info'] };
  const userVisible = filterVisibleTourChapters(merged, siUser, makePerm(siUser.permissions), { includeDisabledForAdmin: true });
  assert.ok(userVisible.some(c => c.id === 'custom_mass_sop'));
  assert.ok(!userVisible.some(c => c.id === 'custom_disabled'));

  // Auto-flow includes custom chapter marked include_in_auto_flow
  const flowIds = computeDefaultFlowIds(userVisible, siUser);
  assert.ok(flowIds.includes('custom_mass_sop'));

  // Admin sees disabled custom chapter in center so they can re-enable/edit it, but auto-flow excludes disabled
  const admin = { id: 1, username: 'admin', is_admin: true, permissions: ['*'] };
  const adminVisible = filterVisibleTourChapters(merged, admin, makePerm(['*']), { includeDisabledForAdmin: true });
  assert.ok(adminVisible.some(c => c.id === 'custom_disabled'));
  const adminFlow = computeDefaultFlowIds(adminVisible, admin);
  assert.ok(!adminFlow.includes('custom_disabled'));
  assert.ok(adminFlow.includes('manage_master'));
});
