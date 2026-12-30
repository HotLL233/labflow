const fs = require('node:fs');
const path = require('node:path');

const STATUSES = new Set(['local', 'source-only', 'tag-only', 'docker-only',
  'published', 'current-official', 'superseded', 'rolled-back',
  'historical-assets-archive']);

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
  const header = lines[0].split(',');
  return lines.slice(1).map(line => {
    const cells = line.split(',');
    const row = {};
    header.forEach((name, i) => { row[name] = (cells[i] || '').trim(); });
    return row;
  });
}

function violations(rows, readmeText, snapshotVersions) {
  const bad = [];
  const seen = new Set();
  const versions = new Set(rows.map(r => r.version));
  let officials = [];
  for (const row of rows) {
    if (seen.has(row.version)) bad.push(`duplicate ledger row: ${row.version}`);
    seen.add(row.version);
    if (!STATUSES.has(row.status)) bad.push(`unknown status ${row.status} for ${row.version}`);
    if (row.status === 'current-official') officials.push(row.version);
    if (row.status === 'published' && (row.tag_exists !== 'True' || row.release_exists !== 'True')) {
      bad.push(`published row must have tag and release: ${row.version}`);
    }
    if (row.status === 'tag-only' && row.release_exists === 'True') {
      bad.push(`tag-only row must not claim a release: ${row.version}`);
    }
    if (row.status === 'source-only' && row.tag_exists === 'True') {
      bad.push(`source-only row must not claim a tag: ${row.version}`);
    }
    if (row.rollback_to && !versions.has(row.rollback_to)) {
      bad.push(`rollback target missing from ledger: ${row.version} -> ${row.rollback_to}`);
    }
  }
  if (officials.length !== 1) {
    bad.push(`exactly one current-official row required, found ${officials.length}`);
  } else if (readmeText && !readmeText.includes(`当前正式交付版本为 **${officials[0]}**`)) {
    bad.push(`README official pointer does not match ledger current-official ${officials[0]}`);
  }
  if (snapshotVersions) {
    for (const version of snapshotVersions) {
      if (!versions.has(version)) bad.push(`snapshot missing ledger row: ${version}`);
    }
  }
  return bad;
}

module.exports = { parseCsv, violations, STATUSES };
if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const rows = parseCsv(fs.readFileSync(
    path.join(root, 'docs/releases/版本与发布索引.csv'), 'utf8'));
  const readmePath = path.join(root, 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const sourceDir = path.join(root, 'source');
  let snapshots = null;
  if (fs.existsSync(sourceDir)) {
    snapshots = fs.readdirSync(sourceDir)
      .filter(name => name.startsWith('LabFlow-PostgreSQL-v'))
      .map(name => 'v' + name.slice('LabFlow-PostgreSQL-v'.length));
  } else {
    console.log('source/ not checked out; snapshot coverage check skipped.');
  }
  const bad = violations(rows, readme, snapshots);
  if (bad.length) {
    console.error(`Version ledger violations:\n${bad.slice(0, 20).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Version ledger passed: ${rows.length} rows, one current-official, rollback targets resolve.`);
  }
}
