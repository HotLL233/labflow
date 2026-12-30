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
  simulateRoleVisibleChapters,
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
    assert.equal(ch.steps[0].route, '/', `chapter ${ch.id} must start on '/' entry card`);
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

  // Every visible chapter for RD user starts from its '/' card
  for (const ch of visible) {
    assert.equal(ch.steps[0].route, '/', `RD visible chapter ${ch.id} must start on '/'`);
  }

  // Stats chapter for RD-only user starts at home card -> /sample stats btn -> /sample/stats
  const statsChapter = visible.find(c => c.id === 'stats');
  assert.deepEqual(statsChapter.steps.map(s => s.route), ['/', '/sample', '/sample/stats']);

  // Analysis public account starts from '/' card, then hits public-account picker before portal/entry/stats
  const analysisPub = {
    id: 20,
    username: 'pub_ana',
    is_admin: false,
    is_analysis_public_account: true,
    permissions: ['entry:workload', 'entry:sample-info', 'stats:portal:workload', 'portal:materials', 'sample:collect', 'sample-info:collect'],
    role_identity_keys: ['analyst'],
  };
  assert.equal(isPublicAccountUser(analysisPub), true);
  const pubVisible = filterVisibleTourChapters(merged, analysisPub, makePerm(analysisPub.permissions));
  const wlCh = pubVisible.find(c => c.id === 'analysis_entry_fill');
  assert.equal(wlCh.steps[0].id, 'wl-home-card');
  assert.equal(wlCh.steps[1].id, 'wl-picker');
  const siCh = pubVisible.find(c => c.id === 'si_entry_fill');
  assert.equal(siCh.steps[0].id, 'si-home-card');
  assert.equal(siCh.steps[1].id, 'si-picker');
  assert.equal(siCh.steps[siCh.steps.length - 1].id, 'si-record-list-analysis');
  const pubStats = pubVisible.find(c => c.id === 'stats');
  assert.equal(pubStats.steps[1].id, 'stats-wl-picker');
  assert.ok(!pubVisible.some(c => c.id === 'personnel_materials'), 'public account must not see materials-only chapter');
});

test('multi-role filtering keeps continuous step numbers, accurate demo copy, and zero broken routes', () => {
  const merged = mergeTourChapters(TOUR_CHAPTERS, [], {});
  const circled = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮'];
  const assertContinuousNumbers = chapters => {
    for (const ch of chapters) {
      ch.steps.forEach((step, idx) => {
        assert.ok(
          step.title.startsWith(`${circled[idx]} `),
          `chapter ${ch.id} step ${idx} expected prefix "${circled[idx]} ", got "${step.title}"`,
        );
      });
    }
  };

  // 1. Analysis leader with stats:portal:rd (NO entry:sample), manage:master-import, manage:users, legacy help:edit
  const anLeader = {
    id: 40,
    username: 'an_leader',
    is_admin: false,
    is_system_admin: false,
    permissions: [
      'entry:workload', 'entry:auxiliary', 'entry:sample-info',
      'sample:collect', 'sample:return', 'sample:record-workload',
      'sample-info:collect', 'sample-info:complete', 'sample-info:return',
      'stats:portal:workload', 'stats:portal:rd', 'stats:portal:sample-info',
      'feedback:personnel:view', 'portal:materials',
      'manage:master-import', 'manage:users', 'help:edit',
    ],
    role_identity_keys: ['analysis_leader'],
  };
  const leaderChapters = filterVisibleTourChapters(merged, anLeader, makePerm(anLeader.permissions));
  assertContinuousNumbers(leaderChapters);
  // Must NOT show empty manage_system due to legacy help:edit
  assert.ok(!leaderChapters.some(c => c.id === 'manage_system'));
  // Manage chapters dynamically count accessible items and exclude admin-only /manage/sessions
  const masterCh = leaderChapters.find(c => c.id === 'manage_master');
  assert.equal(masterCh.title, '管理 · 主数据（1 项）');
  const peopleCh = leaderChapters.find(c => c.id === 'manage_people');
  assert.equal(peopleCh.title, '管理 · 权限与人员（1 项）');
  assert.ok(!peopleCh.steps.some(s => s.id === 'manage-sessions'));
  // Stats skips nonexistent /sample home card & portal when lacking entry:sample, goes straight to /sample/stats
  const leaderStats = leaderChapters.find(c => c.id === 'stats');
  assert.ok(!leaderStats.steps.some(s => s.id === 'stats-rd-home' || s.id === 'stats-rd-portal'));
  assert.ok(leaderStats.steps.some(s => s.id === 'stats-rd'));
  // Demo rows use analysis-specific copy (not mentioning revert-status or return-confirm)
  const leaderRec = leaderChapters.find(c => c.id === 'rd_records_flow');
  assert.equal(leaderRec.steps[leaderRec.steps.length - 1].id, 'rec-table-analysis');
  const leaderSi = leaderChapters.find(c => c.id === 'si_entry_fill');
  assert.equal(leaderSi.steps[leaderSi.steps.length - 1].id, 'si-record-list-analysis');

  // 2. RD personal user without portal:materials
  const rdPersonal = {
    id: 41,
    username: 'rd_personal',
    is_admin: false,
    permissions: ['entry:sample', 'entry:sample-info', 'sample-info:create', 'records:rd:edit-created', 'records:rd:return-confirm', 'feedback:personnel:view'],
    role_identity_keys: ['rd_sender'],
  };
  const rdChapters = filterVisibleTourChapters(merged, rdPersonal, makePerm(rdPersonal.permissions));
  assertContinuousNumbers(rdChapters);
  const rdPc = rdChapters.find(c => c.id === 'personnel_materials');
  assert.equal(rdPc.title, '人员变动通知');
  const rdRec = rdChapters.find(c => c.id === 'rd_records_flow');
  assert.equal(rdRec.steps[rdRec.steps.length - 1].id, 'rec-table-rd');
  const rdSi = rdChapters.find(c => c.id === 'si_entry_fill');
  assert.equal(rdSi.steps[rdSi.steps.length - 1].id, 'si-record-list-rd');

  // 3. Admin does not bounce twice in rd_records_flow and gets full admin demo copy
  const admin = { id: 1, username: 'admin', is_admin: true, permissions: ['*'] };
  const adminChapters = filterVisibleTourChapters(merged, admin, makePerm(['*']));
  assertContinuousNumbers(adminChapters);
  const adminRec = adminChapters.find(c => c.id === 'rd_records_flow');
  assert.equal(adminRec.steps.length, 4);
  assert.deepEqual(adminRec.steps.map(s => s.route), ['/', '/sample', '/sample-records', '/sample-records']);
  assert.equal(adminRec.steps[3].id, 'rec-table-full');
  const adminSi = adminChapters.find(c => c.id === 'si_entry_fill');
  assert.equal(adminSi.steps[adminSi.steps.length - 1].id, 'si-record-list-admin');
});

test('tour-policy controls global toggle, per-chapter toggle, role whitelist, auto-flow, and role simulation', () => {
  const policy = {
    version: 1,
    global_enabled: true,
    auto_popup_enabled: true,
    chapters: {
      common: { auto_flow: false },
      rd_entry_fill: { audience_mode: 'roles', role_ids: [10], auto_flow: true },
      stats: { enabled: false },
      personnel_materials: { audience_mode: 'roles', role_ids: [] },
    },
  };
  const merged = mergeTourChapters(TOUR_CHAPTERS, [], {}, policy);

  const rdRole10 = {
    id: 101,
    username: 'rd_10',
    is_admin: false,
    permissions: ['entry:sample', 'stats:portal:rd', 'feedback:personnel:view'],
    role_ids: [10],
    role_identity_keys: ['rd_sender'],
  };
  const rdRole12 = {
    ...rdRole10,
    id: 102,
    username: 'rd_12',
    role_ids: [12],
    role_identity_keys: ['rd_leader'],
  };

  const vis10 = filterVisibleTourChapters(merged, rdRole10, makePerm(rdRole10.permissions), { globalEnabled: policy.global_enabled });
  const vis12 = filterVisibleTourChapters(merged, rdRole12, makePerm(rdRole12.permissions), { globalEnabled: policy.global_enabled });

  // Role 10 sees rd_entry_fill; Role 12 is excluded by role whitelist even though it has entry:sample
  assert.ok(vis10.some(c => c.id === 'rd_entry_fill'));
  assert.ok(!vis12.some(c => c.id === 'rd_entry_fill'));
  // Disabled chapter (stats) and empty-role-whitelist chapter (personnel_materials) are hidden for both
  assert.ok(!vis10.some(c => c.id === 'stats'));
  assert.ok(!vis10.some(c => c.id === 'personnel_materials'));
  // common has policyAutoFlow=false so it stays visible manually but is excluded from auto-flow
  assert.ok(vis10.some(c => c.id === 'common'));
  const flow10 = computeDefaultFlowIds(vis10, rdRole10);
  assert.ok(!flow10.includes('common'));
  assert.ok(flow10.includes('rd_entry_fill'));

  // Global disabled hides everything for non-admins, but admin still sees all chapters in management view
  const hiddenNonAdmin = filterVisibleTourChapters(merged, rdRole10, makePerm(rdRole10.permissions), { globalEnabled: false });
  assert.equal(hiddenNonAdmin.length, 0);
  const admin = { id: 1, username: 'admin', is_admin: true, permissions: ['*'] };
  const adminAll = filterVisibleTourChapters(merged, admin, makePerm(['*']), { includeDisabledForAdmin: true, globalEnabled: false });
  assert.equal(adminAll.length, TOUR_CHAPTERS.length);

  // Role simulation helper predicts exact visibility & auto-flow for both personal and public roles
  const simPersonal = simulateRoleVisibleChapters(merged, {
    id: 10,
    name: '研究院-研发送样员',
    permissions: rdRole10.permissions,
    role_purpose: 'personal',
    identity_key: 'rd_sender',
  }, true);
  assert.ok(simPersonal.visible.some(c => c.id === 'rd_entry_fill'));
  assert.ok(!simPersonal.visible.some(c => c.id === 'stats'));
  assert.equal(simPersonal.isPublic, false);
  assert.ok(!simPersonal.autoFlowIds.has('common'));
  assert.ok(simPersonal.autoFlowIds.has('rd_entry_fill'));

  const simPublic = simulateRoleVisibleChapters(merged, {
    id: 10,
    name: '研发送样公共账号',
    permissions: ['entry:sample'],
    role_purpose: 'public_rd',
    is_public_account: true,
  }, true);
  assert.equal(simPublic.isPublic, true);
  assert.equal(simPublic.autoFlowIds.size, 0);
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
