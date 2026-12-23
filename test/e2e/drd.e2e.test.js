// End-to-end: linked decisions (DRD) and literal expressions. One it() per scenario in
// test/e2e/scenarios/drd.md; assertions follow the expected behavior there.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import {
  tempDir,
  runCli,
  writeWorkbook,
  readWorkbook,
  decisionSheet,
  parseDmn,
  readText,
  listFiles,
} from './helpers.js';

const MODEL_SCHEMA = JSON.parse(
  readFileSync(new URL('../../schema/model.schema.json', import.meta.url), 'utf8'),
);

// Multi-step round trips launch several CLI processes on shared CI runners.
const cliSuite = { timeout: 30_000 };

let tmp;
beforeEach(() => {
  tmp = tempDir('e2d-drd-');
  writeFileSync(p('excel2dmn.config.json'), JSON.stringify({ drd: { autoLink: true } }));
});
afterEach(() => tmp.cleanup());

const p = (...parts) => join(tmp.dir, ...parts);
const cli = (args) => runCli(args, { cwd: tmp.dir });

// --- W-DRD ------------------------------------------------------------------

function seasonSheet({ output = 'SEASON' } = {}) {
  return decisionSheet(
    [
      { marker: 'policy', name: 'FIRST' },
      { marker: 'ID', name: 'SEASON' },
      { marker: 'input', name: 'month', type: 'integer', label: 'Month' },
      { marker: 'output', name: output, type: 'string', label: 'Season' },
    ],
    [
      [null, null, '[6..8]', '"summer"'],
      [null, null, '-', '"winter"'],
    ],
  );
}

function literalSheet({ name = 'gross', type = 'double', text = 'amount * 1.2', extra = [] } = {}) {
  const cols = [
    { marker: 'ID', name: 'GROSS' },
    { marker: 'name', name: 'Gross amount' },
    { marker: 'expression', name, type },
    ...extra,
  ];
  return decisionSheet(cols, [[null, null, text, ...extra.map(() => null)]]);
}

function dishSheet({ season = 'SEASON' } = {}) {
  return decisionSheet(
    [
      { marker: 'policy', name: 'FIRST' },
      { marker: 'ID', name: 'DISH' },
      { marker: 'description', name: 'Picks the dish' },
      { marker: 'input', name: season, type: 'string', label: 'Season' },
      { marker: 'input', name: 'gross', type: 'double', label: 'Gross' },
      { marker: 'output', name: 'dish', type: 'string', label: 'Dish' },
    ],
    [
      [null, null, null, '"summer"', '-', '"Salad"'],
      [null, null, null, '-', '> 100', '"Steak"'],
      [null, null, null, '-', '-', '"Stew"'],
    ],
  );
}

const otherSheet = () =>
  decisionSheet(
    [
      { marker: 'ID', name: 'OTHER' },
      { marker: 'input', name: 'x', type: 'integer', label: 'X' },
      { marker: 'output', name: 'y', type: 'integer', label: 'Y' },
    ],
    [[null, '-', '1']],
  );

function wDrd({ season, dishInput, other = true } = {}) {
  return {
    'Season DMN': seasonSheet({ output: season }),
    'Gross DMN': literalSheet(),
    'Dish DMN': dishSheet({ season: dishInput }),
    ...(other ? { 'Other DMN': otherSheet() } : {}),
  };
}

const book = (sheets, name = 'menu_DMN.xlsx') => writeWorkbook(p(name), sheets);

const decisionsOf = (defs) => defs.drgElement.filter((e) => e.$type === 'dmn:Decision');
const reqs = (d) => (d.informationRequirement || []).map((r) => r.requiredDecision.href);

/** Every id attribute in the XML, to check uniqueness. */
const allIds = (xml) => [...xml.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

async function convertOk(file, args = []) {
  const r = cli([file, '--out-dir', 'out', ...args]);
  expect(r.code, r.stderr).toBe(0);
  return r;
}

// --- A. Linking -------------------------------------------------------------

describe('DRD — linking', cliSuite, () => {
  for (const [id, platform] of [
    ['DRD-001', 'camunda7'],
    ['DRD-002', 'camunda8'],
  ]) {
    it(`${id} linked sheets become one DRD file named after the top decision (${platform})`, async () => {
      const f = await book(wDrd());
      const r = await convertOk(f, ['--platform', platform]);
      expect(listFiles(p('out'))).toEqual(['DISH.dmn', 'OTHER.dmn']);
      const xml = readText(p('out', 'DISH.dmn'));
      const defs = await parseDmn(xml);
      const ds = decisionsOf(defs);
      expect(ds.map((d) => d.id)).toEqual(['SEASON', 'GROSS', 'DISH']);
      expect(reqs(ds[2])).toEqual(['#SEASON', '#GROSS']);
      expect(reqs(ds[0])).toEqual([]);
      expect(xml.match(/<dmndi:DMNShape /g)).toHaveLength(3);
      expect(xml.match(/<dmndi:DMNEdge /g)).toHaveLength(2);
      const ids = allIds(xml);
      expect(new Set(ids).size).toBe(ids.length);
      for (const sheet of ['Season DMN', 'Gross DMN', 'Dish DMN'])
        expect(r.stdout).toMatch(new RegExp(`${sheet}[^\\n]*DISH\\.dmn`));
      if (platform === 'camunda8') {
        expect(xml).toContain('modeler:executionPlatform="Camunda Cloud"');
        expect(xml).not.toMatch(/camunda:\w+=/);
      }
    });
  }

  it('DRD-003 a literal-expression sheet becomes a <literalExpression> decision', async () => {
    const f = await book(wDrd());
    await convertOk(f);
    const xml = readText(p('out', 'DISH.dmn'));
    const gross = decisionsOf(await parseDmn(xml)).find((d) => d.id === 'GROSS');
    expect(gross.name).toBe('Gross amount');
    expect(gross.variable).toMatchObject({ name: 'gross', typeRef: 'double' });
    expect(gross.decisionLogic.$type).toBe('dmn:LiteralExpression');
    expect(gross.decisionLogic.text).toBe('amount * 1.2');
  });

  it('DRD-004 a lone literal sheet converts to its own file', async () => {
    const f = await book({ 'Gross DMN': literalSheet() }, 'gross_DMN.xlsx');
    const r = cli([f, '-o', 'gross.dmn']);
    expect(r.code, r.stderr).toBe(0);
    const ds = decisionsOf(await parseDmn(readText(p('gross.dmn'))));
    expect(ds.map((d) => d.id)).toEqual(['GROSS']);
    expect(ds[0].decisionLogic.$type).toBe('dmn:LiteralExpression');
    expect(reqs(ds[0])).toEqual([]);
  });

  /** The input expressions of a decision in a converted file. */
  const inputTexts = async (file, id) =>
    decisionsOf(await parseDmn(readText(p(...file))))
      .find((d) => d.id === id)
      .decisionLogic.input.map((i) => i.inputExpression.text);

  it('DRD-005 the Camunda 7 output name in the workbook is an error on both platforms', async () => {
    const f = await book(wDrd({ season: 'season', dishInput: 'season' }));
    for (const platform of ['camunda7', 'camunda8']) {
      const r = cli([f, '--platform', platform, '--out-dir', platform]);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(
        /Dish DMN!D2[^\n]*season[^\n]*referred to by its id: write 'SEASON'/,
      );
      expect(r.stderr).toMatch(/Season DMN:\s*not converted[^\n]*linked[^\n]*which failed/);
      expect(r.stderr).toMatch(/Gross DMN:\s*not converted[^\n]*linked[^\n]*which failed/);
      expect(listFiles(p(platform))).toEqual(['OTHER.dmn']);
    }
  });

  it('DRD-006 the decision id is rewritten to the output name for Camunda 7', async () => {
    const f = await book(wDrd({ season: 'season' }));
    const c7 = cli([f, '--out-dir', 'c7']);
    expect(c7.code, c7.stderr).toBe(0);
    expect(await inputTexts(['c7', 'DISH.dmn'], 'DISH')).toEqual(['season', 'gross']);
    const c8 = cli([f, '--platform', 'camunda8', '--out-dir', 'c8']);
    expect(c8.code, c8.stderr).toBe(0);
    expect(await inputTexts(['c8', 'DISH.dmn'], 'DISH')).toEqual(['SEASON', 'gross']);
  });

  it('DRD-007 a table with several outputs: ID.out in the workbook, the output name on C7', async () => {
    const pair = decisionSheet(
      [
        { marker: 'ID', name: 'PAIR' },
        { marker: 'input', name: 'k', type: 'integer', label: 'K' },
        { marker: 'output', name: 'a', type: 'integer', label: 'A' },
        { marker: 'output', name: 'b', type: 'integer', label: 'B' },
      ],
      [[null, '-', '1', '2']],
    );
    const use = (input) =>
      decisionSheet(
        [
          { marker: 'ID', name: 'USE' },
          { marker: 'input', name: input, type: 'integer', label: 'In' },
          { marker: 'output', name: 'r', type: 'integer', label: 'R' },
        ],
        [[null, '-', '0']],
      );
    const byPath = await book({ 'Pair DMN': pair, 'Use DMN': use('PAIR.a + 1') }, 'path_DMN.xlsx');
    const c8 = cli([byPath, '--platform', 'camunda8', '--out-dir', 'c8']);
    expect(c8.code, c8.stderr).toBe(0);
    const ds = decisionsOf(await parseDmn(readText(p('c8', 'USE.dmn'))));
    expect(reqs(ds.find((d) => d.id === 'USE'))).toEqual(['#PAIR']);
    expect(await inputTexts(['c8', 'USE.dmn'], 'USE')).toEqual(['PAIR.a + 1']);
    const c7 = cli([byPath, '--out-dir', 'c7']);
    expect(c7.code, c7.stderr).toBe(0);
    expect(await inputTexts(['c7', 'USE.dmn'], 'USE')).toEqual(['a + 1']);

    for (const [input, msg] of [
      ['a', /write 'PAIR\.a'/],
      ['PAIR.c', /has no output 'c' — write one of 'PAIR\.a', 'PAIR\.b'/],
    ]) {
      const bad = await book({ 'Pair DMN': pair, 'Use DMN': use(input) }, `bad_DMN.xlsx`);
      for (const platform of ['camunda7', 'camunda8']) {
        const r = cli([bad, '--platform', platform, '--out-dir', `b_${platform}`]);
        expect(r.code, input).toBe(1);
        expect(r.stderr).toMatch(msg);
      }
    }
    // The whole result context: Camunda 8 only.
    const whole = await book({ 'Pair DMN': pair, 'Use DMN': use('PAIR') }, 'whole_DMN.xlsx');
    expect(cli([whole, '--platform', 'camunda8', '--out-dir', 'w8']).code).toBe(0);
    const w7 = cli([whole, '--out-dir', 'w7']);
    expect(w7.code).toBe(1);
    expect(w7.stderr).toMatch(/all outputs of decision 'PAIR'[^\n]*Camunda 7/);
  });

  it('DRD-013 two required results that share a Camunda 7 name are an error on C7', async () => {
    const part = (id) =>
      decisionSheet(
        [
          { marker: 'ID', name: id },
          { marker: 'input', name: 'x', type: 'integer', label: 'X' },
          { marker: 'output', name: 'score', type: 'integer', label: 'Score' },
        ],
        [[null, '-', '1']],
      );
    const sum = decisionSheet(
      [
        { marker: 'ID', name: 'SUM' },
        { marker: 'input', name: 'A + B', type: 'integer', label: 'Total' },
        { marker: 'output', name: 'ok', type: 'boolean', label: 'Ok' },
      ],
      [[null, '-', 'true']],
    );
    const f = await book({ 'A DMN': part('A'), 'B DMN': part('B'), 'Sum DMN': sum });
    const r = cli([f, '--out-dir', 'out']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/results of decisions 'A' and 'B' would both be named 'score'/);
    const c8 = cli([f, '--platform', 'camunda8', '--out-dir', 'c8']);
    expect(c8.code, c8.stderr).toBe(0);
  });

  it('DRD-008 a name provided by two decisions is an error', async () => {
    const scorer = (id) =>
      decisionSheet(
        [
          { marker: 'ID', name: id },
          { marker: 'input', name: 'x', type: 'integer', label: 'X' },
          { marker: 'output', name: 'score', type: 'integer', label: 'Score' },
        ],
        [[null, '-', '1']],
      );
    const user = decisionSheet(
      [
        { marker: 'ID', name: 'USER' },
        { marker: 'input', name: 'score', type: 'integer', label: 'Score' },
        { marker: 'output', name: 'ok', type: 'boolean', label: 'Ok' },
      ],
      [[null, '-', 'true']],
    );
    const f = await book({ 'S1 DMN': scorer('S1'), 'S2 DMN': scorer('S2'), 'User DMN': user });
    const r = cli([f, '--out-dir', 'out']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/more than one decision \('S1', 'S2'\)/);
  });

  it('DRD-009 a requirement cycle is an error', async () => {
    const node = (id, input) =>
      decisionSheet(
        [
          { marker: 'ID', name: id },
          { marker: 'input', name: input, type: 'string', label: 'In' },
          { marker: 'output', name: id, type: 'string', label: 'Out' },
        ],
        [[null, '-', '"x"']],
      );
    const f = await book({ 'A DMN': node('A', 'B'), 'B DMN': node('B', 'A') });
    const r = cli([f, '--out-dir', 'out']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/requirement cycle \(A → B → A\)/);
  });

  it('DRD-010 drd.autoLink: false keeps one file per sheet', async () => {
    writeFileSync(p('cfg.json'), JSON.stringify({ drd: { autoLink: false } }));
    const f = await book(wDrd());
    await convertOk(f, ['--config', 'cfg.json']);
    expect(listFiles(p('out'))).toEqual(['DISH.dmn', 'GROSS.dmn', 'OTHER.dmn', 'SEASON.dmn']);
    for (const file of listFiles(p('out')))
      expect(readText(p('out', file))).not.toContain('informationRequirement');
  });

  it('DRD-011 -o is refused when the workbook yields several files, accepted for one DRD', async () => {
    const f = await book(wDrd());
    const r = cli([f, '-o', 'x.dmn']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/one set of linked sheets/);
    expect(r.stderr).toMatch(/--out-dir/);
    expect(existsSync(p('x.dmn'))).toBe(false);

    const one = await book(wDrd({ other: false }), 'one_DMN.xlsx');
    const ok = cli([one, '-o', 'x.dmn']);
    expect(ok.code, ok.stderr).toBe(0);
    const ds = decisionsOf(await parseDmn(readText(p('x.dmn'))));
    expect(ds.map((d) => d.id)).toEqual(['SEASON', 'GROSS', 'DISH']);
  });

  it('DRD-012 the .model.json of a DRD lists every decision and validates', async () => {
    const f = await book(wDrd());
    await convertOk(f, ['--json']);
    const model = JSON.parse(readText(p('out', 'DISH.model.json')));
    expect(model.decisions.map((d) => d.id)).toEqual(['SEASON', 'GROSS', 'DISH']);
    expect(model.decisions[2].requires).toEqual(['SEASON', 'GROSS']);
    expect(model.decisions[1].literalExpression).toEqual({
      variable: 'gross',
      typeRef: 'double',
      text: 'amount * 1.2',
    });
    const validate = new Ajv({ allErrors: true, strict: false }).compile(MODEL_SCHEMA);
    expect(validate(model), JSON.stringify(validate.errors)).toBe(true);
  });
});

// --- B. Literal-sheet errors ------------------------------------------------

describe('DRD — literal sheet errors', cliSuite, () => {
  const cases = [
    ['missing variable name', { name: null }, /Gross DMN!C2[^\n]*missing variable name/],
    ['not a FEEL name', { name: '1abc' }, /Gross DMN!C2[^\n]*not a FEEL name/],
    ['missing typeRef', { type: null }, /Gross DMN!C3[^\n]*missing typeRef/],
    ['no FEEL text', { text: null }, /Gross DMN!C5[^\n]*has no FEEL text/],
    ['wildcard in a literal expression', { text: '-' }, /Gross DMN!C5[^\n]*invalid FEEL/],
    ['invalid FEEL', { text: 'amount *' }, /Gross DMN!C5[^\n]*expression 'gross'/],
    [
      'second expression column',
      { extra: [{ marker: 'expression', name: 'net', type: 'double' }] },
      /Gross DMN!D1[^\n]*more than one expression column/,
    ],
    [
      'input next to expression',
      { extra: [{ marker: 'input', name: 'x', type: 'integer' }] },
      /Gross DMN!D1[^\n]*either a decision table/,
    ],
  ];
  for (const [what, opts, msg] of cases)
    it(`DRD-020 literal sheet error: ${what}`, async () => {
      const f = await book({ 'Gross DMN': literalSheet(opts) }, 'lit_DMN.xlsx');
      const r = cli([f, '--out-dir', 'out']);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(msg);
      expect(existsSync(p('out', 'GROSS.dmn'))).toBe(false);
    });
});

// --- C. Import --------------------------------------------------------------

const DMN_HEAD = (extra = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:modeler="http://camunda.org/schema/modeler/1.0" id="defs" name="D" namespace="http://camunda.org/schema/1.0/dmn"${extra}>`;

const table = (id, { input, output, requires = [] }) => `
  <decision id="${id}" name="${id}">
    ${requires.map((r) => `<informationRequirement id="ir_${id}_${r}"><requiredDecision href="#${r}" /></informationRequirement>`).join('')}
    <decisionTable id="t_${id}">
      <input id="i_${id}"><inputExpression id="ie_${id}" typeRef="string"><text>${input}</text></inputExpression></input>
      <output id="o_${id}" name="${output}" typeRef="string" />
      <rule id="r_${id}"><inputEntry id="ue_${id}"><text>-</text></inputEntry><outputEntry id="oe_${id}"><text>"v"</text></outputEntry></rule>
    </decisionTable>
  </decision>`;

describe('DRD — import', cliSuite, () => {
  it('DRD-030 import of a DRD gives one sheet per decision and round-trips', async () => {
    const f = await book(wDrd({ other: false }));
    await convertOk(f);
    const imp = cli(['import', 'out/DISH.dmn', '-o', 'back.xlsx']);
    expect(imp.code, imp.stderr).toBe(0);
    expect(imp.stderr).not.toMatch(/⚠/);
    const wb = await readWorkbook(p('back.xlsx'));
    expect(Object.keys(wb)).toHaveLength(3);
    const lit = Object.values(wb).find((rows) => rows[0].includes('expression'));
    const c = lit[0].indexOf('expression');
    expect([lit[1][c], lit[2][c], lit[4][c]]).toEqual(['gross', 'double', 'amount * 1.2']);
    expect(lit[0]).not.toContain('policy');

    const again = cli(['back.xlsx', '--out-dir', 'again']);
    expect(again.code, again.stderr).toBe(0);
    const ds = decisionsOf(await parseDmn(readText(p('again', 'DISH.dmn'))));
    expect(ds.map((d) => d.id)).toEqual(['SEASON', 'GROSS', 'DISH']);
    expect(reqs(ds[2])).toEqual(['#SEASON', '#GROSS']);
  });

  it('DRD-031 import warns when a requirement cannot be derived again from names', async () => {
    writeFileSync(
      p('lost.dmn'),
      `${DMN_HEAD()}${table('A', { input: 'x', output: 'a' })}${table('B', { input: 'y', output: 'b', requires: ['A'] })}</definitions>`,
    );
    const r = cli(['import', 'lost.dmn']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/requires 'A' in the DMN[^\n]*the link is lost/);
  });

  it('DRD-032 import warns about DRD elements it leaves out', async () => {
    writeFileSync(
      p('extra.dmn'),
      `${DMN_HEAD()}
  <inputData id="amount" name="Amount" />
  <businessKnowledgeModel id="bkm" name="Helper" />${table('A', { input: 'amount', output: 'a' })}</definitions>`,
    );
    const r = cli(['import', 'extra.dmn']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/input data 'amount'[^\n]*is not imported/);
    expect(r.stderr).toMatch(/business knowledge model 'bkm'[^\n]*is not imported/);
  });

  it('DRD-033 import warns when re-conversion would reject a reference', async () => {
    writeFileSync(
      p('c8.dmn'),
      `${DMN_HEAD(' modeler:executionPlatform="Camunda Cloud" modeler:executionPlatformVersion="8.6.0"')}${table('A', { input: 'x', output: 'a' })}${table('B', { input: 'a', output: 'b', requires: ['A'] })}</definitions>`,
    );
    const r = cli(['import', 'c8.dmn']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/write 'A'[^\n]*converting the template fails/);
  });
});

describe('safe DRD migration', cliSuite, () => {
  it('preserves independent files with the default configuration', async () => {
    writeFileSync(p('excel2dmn.config.json'), '{}');
    await convertOk(await book(wDrd()));
    expect(listFiles(p('out'))).toEqual(['DISH.dmn', 'GROSS.dmn', 'OTHER.dmn', 'SEASON.dmn']);
  });
  it('warns when an external or missing decision cannot be restored', () => {
    writeFileSync(
      p('missing.dmn'),
      DMN_HEAD() + table('B', { input: 'x', output: 'y', requires: ['A'] }) + '</definitions>',
    );
    const r = cli(['import', 'missing.dmn']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/requires 'A'.*missing or external/);
  });
  it('rewrites references to an id that changes on conversion, and keeps ids on request', async () => {
    writeFileSync(
      p('case.dmn'),
      DMN_HEAD(' modeler:executionPlatform="Camunda Cloud"') +
        table('priceDecision', { input: 'x', output: 'net' }) +
        table('B', { input: 'priceDecision', output: 'y', requires: ['priceDecision'] }) +
        '</definitions>',
    );
    const imp = cli(['import', 'case.dmn']);
    expect(imp.code, imp.stderr).toBe(0);
    expect(imp.stderr).not.toMatch(/⚠/);
    const wb = await readWorkbook(p('case.xlsx'));
    expect(Object.entries(wb).find(([n]) => n.startsWith('B'))[1][1]).toContain('PRICEDECISION');
    const c8 = cli(['case.xlsx', '--platform', 'camunda8', '--out-dir', 'c8']);
    expect(c8.code, c8.stderr).toBe(0);
    expect(reqs(decisionsOf(await parseDmn(readText(p('c8', 'B.dmn'))))[1])).toEqual([
      '#PRICEDECISION',
    ]);
    writeFileSync(
      p('excel2dmn.config.json'),
      JSON.stringify({
        platform: 'camunda8',
        drd: { autoLink: true },
        identity: { sanitizeId: false },
      }),
    );
    expect(cli(['import', 'case.dmn', '-o', 'keep.xlsx']).code).toBe(0);
    await convertOk('keep.xlsx');
    const ds = decisionsOf(await parseDmn(readText(p('out', 'B.dmn'))));
    expect(reqs(ds[1])).toEqual(['#priceDecision']);
  });
});

describe('DRD — import writes references the workbook way', () => {
  it('DRD-034 a Camunda 7 source gets Camunda 8 names in Excel and converts back unchanged', async () => {
    writeFileSync(
      p('c7.dmn'),
      `${DMN_HEAD()}
  <decision id="Pair" name="Pair">
    <decisionTable id="t_P">
      <input id="i_P"><inputExpression id="ie_P" typeRef="integer"><text>k</text></inputExpression></input>
      <output id="o_Pa" name="a" typeRef="integer" /><output id="o_Pb" name="b" typeRef="integer" />
      <rule id="r_P"><inputEntry id="ue_P"><text>-</text></inputEntry><outputEntry id="oa_P"><text>1</text></outputEntry><outputEntry id="ob_P"><text>2</text></outputEntry></rule>
    </decisionTable>
  </decision>${table('Use', { input: 'a + 1', output: 'r', requires: ['Pair'] })}</definitions>`,
    );
    const imp = cli(['import', 'c7.dmn', '-o', 'c7.xlsx']);
    expect(imp.code, imp.stderr).toBe(0);
    expect(imp.stderr).not.toMatch(/⚠/);
    const wb = await readWorkbook(p('c7.xlsx'));
    const use = Object.entries(wb).find(([n]) => n.startsWith('Use'))[1];
    expect(use[1]).toContain('PAIR.a + 1'); // ids are upper-cased on conversion (identity.idCase)
    const back = cli(['c7.xlsx', '--out-dir', 'back']);
    expect(back.code, back.stderr).toBe(0);
    const ds = decisionsOf(await parseDmn(readText(p('back', 'USE.dmn'))));
    const u = ds.find((d) => d.id === 'USE');
    expect(u.decisionLogic.input[0].inputExpression.text).toBe('a + 1');
    expect(reqs(u)).toEqual(['#PAIR']);
  });
});
