// Build in isolation. npm only applies overrides from the consumer's root package.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const root = process.cwd();
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const pkg = read('package.json');
const lock = read('package-lock.json').packages;
const work = mkdtempSync(join(tmpdir(), 'excel2dmn-release-'));
const build = join(work, 'build');
const consumer = join(work, 'consumer');
function npm(cwd, ...args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' });
}

try {
  for (const file of ['package.json', 'package-lock.json', ...pkg.files]) {
    if (file !== 'THIRD-PARTY-NOTICES.txt') cpSync(file, join(build, file), { recursive: true });
  }
  npm(build, 'ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit');
  npm(build, 'audit', '--omit=dev', '--audit-level=high');

  execFileSync(process.execPath, [join(root, 'scripts/third-party-notices.js')], {
    cwd: build,
    stdio: 'inherit',
  });

  // Describe the tested overrides in the bundled copy only. Leave ExcelJS code intact.
  const manifest = join(build, 'node_modules/exceljs/package.json');
  const excel = read(manifest);
  const versions = {};
  for (const name of ['unzipper', 'uuid']) {
    assert.ok(excel.dependencies[name], 'Review ExcelJS dependencies before repacking');
    versions[name] = lock['node_modules/' + name].version;
    excel.dependencies[name] = versions[name];
  }
  writeFileSync(manifest, JSON.stringify(excel, null, 2) + '\n');
  appendFileSync(
    join(build, 'THIRD-PARTY-NOTICES.txt'),
    '\nBundled ExcelJS manifest updated for the tested dependencies: ' +
      JSON.stringify(versions) +
      '\n',
  );
  npm(build, 'pack', '--ignore-scripts', '--silent');
  const archive = pkg.name + '-' + pkg.version + '.tgz';
  const tarball = join(build, archive);

  // Install outside the repository so no parent override or node_modules can mask a regression.
  cpSync('definitions/shipping_rates_DMN.xlsx', join(consumer, 'shipping_rates_DMN.xlsx'));
  writeFileSync(join(consumer, 'package.json'), '{"name":"package-check","private":true}');
  npm(consumer, 'install', '--ignore-scripts', '--no-fund', '--no-audit', tarball);
  npm(consumer, 'ls', '--all', '--omit=dev', 'unzipper', 'uuid');
  npm(consumer, 'audit', '--omit=dev', '--audit-level=high');
  const installed = join(consumer, 'node_modules', pkg.name);
  const fromExcel = createRequire(
    createRequire(join(installed, 'package.json')).resolve('exceljs'),
  );
  for (const [name, version] of Object.entries(versions)) {
    assert.equal(fromExcel(name + '/package.json').version, version);
  }
  execFileSync(
    process.execPath,
    [join(installed, pkg.bin.excel2dmn), 'shipping_rates_DMN.xlsx', '--validate-only'],
    { cwd: consumer, stdio: 'inherit' },
  );
  cpSync(tarball, join(root, archive));
} finally {
  rmSync(work, { recursive: true, force: true });
}
