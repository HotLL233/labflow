const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, violations } = require('../check-version-ledger.cjs');

const header = 'version,source_folder_in_main,tag_exists,release_exists,status,commit,db_migration,data_compatible_with,rollback_to,pretransferred,deployed,notes';
const good = parseCsv([header,
  'v2.5.34,LabFlow-PostgreSQL-v2.5.34,True,True,published,,无,,,,,',
  'v2.5.35,LabFlow-PostgreSQL-v2.5.35,False,False,source-only,,无,v2.5.34,v2.5.34,,,',
  'v2.5.36,LabFlow-PostgreSQL-v2.5.36,True,True,current-official,,无,v2.5.34,v2.5.34,,,',
].join('\n'));
const readme = '当前正式交付版本为 **v2.5.36**';

test('a consistent ledger with matching official pointer passes', () => {
  assert.deepEqual(violations(good, readme, ['v2.5.34', 'v2.5.35', 'v2.5.36']), []);
});

test('missing snapshot rows, duplicate officials and dangling rollback targets fail', () => {
  const bad = parseCsv([header,
    'v2.5.36,LabFlow-PostgreSQL-v2.5.36,True,True,current-official,,无,,v9.9.9,,,',
    'v2.5.37,LabFlow-PostgreSQL-v2.5.37,True,True,current-official,,无,,,,,',
  ].join('\n'));
  const found = violations(bad, readme, ['v2.5.36', 'v2.5.38']);
  assert.ok(found.some(m => m.includes('exactly one current-official')));
  assert.ok(found.some(m => m.includes('rollback target missing')));
  assert.ok(found.some(m => m.includes('snapshot missing ledger row: v2.5.38')));
});

test('status claims must match tag and release facts', () => {
  const bad = parseCsv([header,
    'v2.5.36,LabFlow-PostgreSQL-v2.5.36,True,True,current-official,,无,,,,,',
    'v2.5.46,LabFlow-PostgreSQL-v2.5.46,True,True,tag-only,,无,,,,,',
    'v2.5.35,LabFlow-PostgreSQL-v2.5.35,True,False,source-only,,无,,,,,',
  ].join('\n'));
  const found = violations(bad, readme, null);
  assert.ok(found.some(m => m.includes('tag-only')));
  assert.ok(found.some(m => m.includes('source-only')));
});
