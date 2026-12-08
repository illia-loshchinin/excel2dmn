// Converts every scenario in scenarios.mjs (and the shipped example workbook) to DMN with this
// checkout, then has the real Camunda 7 and Camunda 8 decision engines evaluate the result.
//
//   node test/engine/run.mjs [camunda7|camunda8 ...]
//
// Needs Java (17+ for Camunda 7, 21+ for Camunda 8) and Maven. It is not part of `npm test`:
// the first run downloads the engines from Maven Central. CI runs it in the "engine" workflow.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convert, loadConfig } from '../../src/index.js';
import { decisionSheet, writeWorkbook } from '../e2e/helpers.js';
import { scenarios, camunda8Output } from './scenarios.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..', '..');
const ALL = ['camunda7', 'camunda8'];
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

/** The shipped example workbook (definitions/shipping_rates_DMN.xlsx) and what it must decide. */
const EXAMPLE = {
  workbook: join(REPO, 'definitions', 'shipping_rates_DMN.xlsx'),
  id: 'SHIPPING_RATES',
  outputs: ['shippingMethod', 'deliveryDays'],
  cases: [
    {
      name: 'small EU order',
      input: { orderTotal: 20, region: 'EU', isMember: false, weightKg: 2, tags: 'x' },
      rows: [{ shippingMethod: 'STANDARD', deliveryDays: 5 }],
    },
    {
      name: 'EU member, mid-size order',
      input: { orderTotal: 100, region: 'EU', isMember: true, weightKg: 2, tags: 'x' },
      rows: [{ shippingMethod: 'EXPRESS', deliveryDays: 3 }],
    },
    {
      name: 'US non-member',
      input: { orderTotal: 60, region: 'US', isMember: false, weightKg: 1, tags: 'x' },
      rows: [{ shippingMethod: 'STANDARD', deliveryDays: 8 }],
    },
    {
      name: 'US member, big order',
      input: { orderTotal: 150, region: 'US', isMember: true, weightKg: 1, tags: 'x' },
      rows: [{ shippingMethod: 'EXPRESS', deliveryDays: 3 }],
    },
    {
      name: 'no rule matches',
      input: { orderTotal: 20, region: 'ASIA', isMember: false, weightKg: 1, tags: 'x' },
      rows: [],
    },
  ],
};

const work = mkdtempSync(join(tmpdir(), 'e2d-engine-'));
let failed = false;

try {
  for (const platform of wanted) {
    const dir = join(work, platform);
    mkdirSync(dir, { recursive: true });
    const cfg = loadConfig({ overrides: { platform, output: { outDir: dir } } });
    const manifest = [];

    const add = async (workbook, id, outputs, policy, aggregator, cases) => {
      const { results, problems } = await convert(workbook, { config: cfg });
      if (problems.length)
        throw new Error(`${id} (${platform}): ${problems.map((p) => p.error.message).join('; ')}`);
      const sc = { outputs: outputs.map((name) => ({ name })), policy, aggregator };
      manifest.push({
        dmn: results[0].path,
        cases: cases.map((c) => ({
          name: c.name,
          decision: id,
          input: c.input,
          expect: platform === 'camunda7' ? c.rows : camunda8Output(sc, c.rows),
        })),
      });
    };

    await add(EXAMPLE.workbook, EXAMPLE.id, EXAMPLE.outputs, undefined, undefined, EXAMPLE.cases);

    for (const s of scenarios.filter((x) => (x.platforms ?? ALL).includes(platform))) {
      const columns = [
        ...(s.policy ? [{ marker: 'policy', name: s.policy, type: s.aggregator ?? null }] : []),
        { marker: 'id', name: s.id },
        ...s.inputs.map((c) => ({ marker: 'input', ...c })),
        ...s.outputs.map((c) => ({ marker: 'output', ...c })),
      ];
      const lead = s.policy ? [null, null] : [null];
      const rows = decisionSheet(
        columns,
        s.rules.map((r) => [...lead.slice(0, s.policy ? 1 : 0), null, ...r]),
      );
      const file = join(work, `${platform}-${s.id}_DMN.xlsx`);
      await writeWorkbook(file, { [`${s.id} DMN`]: rows });
      await add(
        file,
        s.id,
        s.outputs.map((o) => o.name),
        s.policy,
        s.aggregator,
        s.cases,
      );
    }

    const manifestPath = join(work, `${platform}.manifest.json`);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log(
      `\n== ${platform}: ${manifest.reduce((n, m) => n + m.cases.length, 0)} cases in ${manifest.length} files`,
    );
    const mvn = spawnSync(
      'mvn',
      [
        '-q',
        '-B',
        '-f',
        join(HERE, platform, 'pom.xml'),
        'compile',
        'exec:exec',
        `-Dmanifest=${manifestPath}`,
      ],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
        encoding: 'utf8',
      },
    );
    process.stdout.write(mvn.stdout);
    // Maven fails on a build problem. The harness ends with "done N cases, F failure(s)": without
    // that line (it crashed) or with a different case count, the run did not evaluate what it should.
    const done = /^done (\d+) cases, (\d+) failure\(s\)$/m.exec(mvn.stdout);
    const expected = manifest.reduce((n, m) => n + m.cases.length, 0);
    if (mvn.status !== 0 || !done || Number(done[1]) !== expected || Number(done[2]) > 0) {
      console.error(
        done ? `${platform}: ${done[2]} failure(s)` : `${platform}: the harness did not finish`,
      );
      failed = true;
    }
  }
} finally {
  if (process.env.KEEP_ENGINE_FILES) console.log(`files kept in ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
