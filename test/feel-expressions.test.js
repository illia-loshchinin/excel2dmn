// FEEL in input expressions (the technical-name row) and in rule cells — spec §3b, §6.4.
import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorkbook, buildDmn, reparse, loadConfig } from '../src/index.js';
import { validateEntry, feelNames } from '../src/feel-validate.js';
import { runCli, tempDir, writeWorkbook, decisionSheet } from './e2e/helpers.js';

const cfg = loadConfig({});

/** Write a one-sheet workbook from a row-major array (null = empty cell). */
async function workbook(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('T DMN');
  rows.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v != null) ws.getCell(r + 1, c + 1).value = v;
    }),
  );
  const path = join(mkdtempSync(join(tmpdir(), 'feel-')), 't.xlsx');
  await wb.xlsx.writeFile(path);
  return path;
}

const table = (inputs, rules, outputs = [['res', 'string']]) => [
  ['policy', 'id', ...inputs.map(() => 'input'), ...outputs.map(() => 'output')],
  ['FIRST', 'T', ...inputs.map((i) => i[0]), ...outputs.map((o) => o[0])],
  [null, null, ...inputs.map((i) => i[1]), ...outputs.map((o) => o[1])],
  [null, null, ...inputs.map(() => 'L'), ...outputs.map(() => 'R')],
  ...rules.map((r) => [null, null, ...r]),
];

describe('input expressions', () => {
  it('accepts FEEL expressions and emits valid, readable clause ids', async () => {
    const path = await workbook(
      table(
        [
          ['person.age', 'integer'],
          ['amount * 1.2', 'double'],
          ['date(orderDate)', 'date'],
        ],
        [['> 18', '< 100', '> date("2020-01-01")', '"A"']],
      ),
    );
    for (const platform of ['camunda7', 'camunda8']) {
      const c = loadConfig({ overrides: { platform } });
      const [model] = await parseWorkbook(path, c);
      const xml = await buildDmn(model, c);
      expect(xml).toContain('<input id="person.age" label="L">');
      expect(xml).toContain('<input id="amount_1_2" label="L">');
      expect(xml).toContain('<inputExpression id="date_orderDate_expression" typeRef="date">');
      expect(xml).toContain('<text>amount * 1.2</text>');
      expect(xml).toContain('<inputEntry id="amount_1_2_1">');
      for (const [, id] of xml.matchAll(/ id="([^"]*)"/g))
        expect(id).toMatch(/^[\p{L}_][\p{L}\p{N}_.-]*$/u);
      expect((await reparse(xml)).warnings).toHaveLength(0);
    }
  });

  it('keeps clause ids unique when two expressions sanitize to the same id', async () => {
    const path = await workbook(
      table(
        [
          ['a + b', 'integer'],
          ['a - b', 'integer'],
        ],
        [['> 1', '> 2', '"A"']],
      ),
    );
    const xml = await buildDmn((await parseWorkbook(path, cfg))[0], cfg);
    expect(xml).toContain('<input id="a_b" ');
    expect(xml).toContain('<input id="a_b_2" ');
  });

  it('reports an input expression with a FEEL syntax error at its name cell', async () => {
    const path = await workbook(table([['amount * * 1', 'integer']], [['> 1', '"A"']]));
    await expect(parseWorkbook(path, cfg)).rejects.toThrow(
      /T DMN!C2\] input expression 'amount \* \* 1': invalid FEEL syntax/,
    );
  });

  it('skips the input-expression check when validation.feel.mode is off', async () => {
    const path = await workbook(table([['amount * * 1', 'integer']], [['> 1', '"A"']]));
    const c = loadConfig({ overrides: { validation: { feel: { mode: 'off' } } } });
    await expect(parseWorkbook(path, c)).resolves.toHaveLength(1);
  });
});

describe('CLI FEEL syntax diagnostics', () => {
  it.each(['camunda7', 'camunda8'])(
    'reports all malformed cells and keeps valid independent sheets on %s',
    async (platform) => {
      const dir = tempDir('feel-cli-');
      try {
        const bad = table(
          [['amount * * 1', 'integer']],
          [['> 5 >', 'if true then']],
          [['res', 'integer']],
        );
        const literal = decisionSheet(
          [
            { marker: 'id', name: 'LIT_BAD' },
            { marker: 'expression', name: 'v', type: 'integer' },
          ],
          [[null, 'amount +']],
        );
        const good = table([['amount', 'integer']], [['> 5', '"ok"']]);
        good[1][1] = 'VALID';
        await writeWorkbook(join(dir.dir, 'syntax-check.xlsx'), {
          'Bad DMN': bad,
          'Literal DMN': literal,
          'Good DMN': good,
        });
        const r = runCli(['syntax-check.xlsx', '--platform', platform, '--out-dir', 'out'], {
          cwd: dir.dir,
        });
        expect(r.code).toBe(1);
        expect(r.stderr).toContain('syntax-check.xlsx');
        expect(r.stderr).toMatch(
          /\[Bad DMN!C2\].*input expression.*invalid FEEL syntax at character \d+/,
        );
        expect(r.stderr).toMatch(/\[Bad DMN!C5\].*input.*invalid FEEL syntax at character \d+/);
        expect(r.stderr).toMatch(/\[Bad DMN!D5\].*output.*invalid FEEL syntax at character \d+/);
        expect(r.stderr).toMatch(
          /\[Literal DMN!B5\].*expression.*invalid FEEL syntax at character \d+/,
        );
        expect(readdirSync(join(dir.dir, 'out'))).toEqual(['VALID.dmn']);
      } finally {
        dir.cleanup();
      }
    },
  );
});

describe('FEEL in rule cells', () => {
  const ok = (text, typeRef, unit = 'unary') =>
    expect(validateEntry(text, typeRef, unit, cfg)).toBeNull();
  const bad = (text, typeRef, re, unit = 'unary') =>
    expect(validateEntry(text, typeRef, unit, cfg)).toMatch(re);

  it('accepts FEEL expressions in string and boolean inputs', () => {
    ok('starts with(?, "A")', 'string');
    ok('matches(?, "^A.*")', 'string');
    ok('string length(?) > 3', 'string');
    ok('? = otherVar', 'string');
    ok('"A", starts with(?, "B")', 'string');
    ok('not(starts with(?, "A"))', 'string');
    ok('? = flag', 'boolean');
    ok('string length(?) > 3', 'string');
  });

  it('still flags missing quotes and literal type mismatches', () => {
    bad('A', 'string', /add quotes: "A"/);
    bad('"A", B', 'string', /add quotes: "B"/);
    bad('5', 'string', /quoted string/);
    bad('flag', 'boolean', /true or false/);
    bad('"true"', 'boolean', /true or false/);
    bad('"5"', 'integer', /valid integer/);
    bad('[1.."9"]', 'integer', /valid integer/);
    bad('> 5 >', 'integer', /invalid FEEL syntax/);
  });

  it('accepts FEEL expressions in string and boolean outputs', () => {
    ok('"A" + suffix', 'string', 'expression');
    ok('upper case(name)', 'string', 'expression');
    ok('if a then "x" else "y"', 'string', 'expression');
    ok('a > b', 'boolean', 'expression');
    ok('base * 1.2', 'integer', 'expression');
  });

  it('rejects expressions when the type turns allowExpressions off', () => {
    const strict = loadConfig({
      overrides: {
        types: {
          string: { allowExpressions: false },
          boolean: { allowExpressions: false },
          number: { allowExpressions: false },
        },
      },
    });
    expect(validateEntry('starts with(?, "A")', 'string', 'unary', strict)).toMatch(
      /allowExpressions/,
    );
    expect(validateEntry('? = flag', 'boolean', 'unary', strict)).toMatch(/true or false/);
    expect(validateEntry('abs(?) > 3', 'integer', 'unary', strict)).toMatch(/allowExpressions/);
    expect(validateEntry('"A"', 'string', 'unary', strict)).toBeNull();
    expect(validateEntry('[1..10]', 'integer', 'unary', strict)).toBeNull();
  });

  it('keeps signed numeric constants and ranges when expressions are disabled', () => {
    const strict = loadConfig({ overrides: { types: { number: { allowExpressions: false } } } });
    for (const text of ['-5', '+5', '-0.25', '+0.25'])
      expect(validateEntry(text, 'integer', 'expression', strict)).toBeNull();
    for (const text of ['> -5', '> +5', '[-5..0]', '[-5..+5]'])
      expect(validateEntry(text, 'integer', 'unary', strict)).toBeNull();
    for (const text of ['1 + 2', '-(1 + 2)', '-x'])
      expect(validateEntry(text, 'integer', 'expression', strict)).toMatch(/allowExpressions/);
    expect(validateEntry('+5', 'string', 'expression', strict)).toMatch(/quoted string/);
  });

  it('converts a table with FEEL in cells and outputs on both platforms', async () => {
    const path = await workbook(
      table(
        [
          ['person.age', 'integer'],
          ['name', 'string'],
          ['flag', 'boolean'],
        ],
        [
          ['> 18', 'starts with(?, "A")', '? = true', '"adult-" + name'],
          ['<= 18', '-', '-', 'upper case(name)'],
          ['-', '-', '-', '"none"'],
        ],
      ),
    );
    for (const platform of ['camunda7', 'camunda8']) {
      const c = loadConfig({ overrides: { platform } });
      const xml = await buildDmn((await parseWorkbook(path, c))[0], c);
      expect(xml).toContain('<text>starts with(?, "A")</text>');
      expect(xml).toContain('<text>"adult-" + name</text>');
      expect(xml).toContain('<text>upper case(name)</text>');
    }
  });

  it('autoQuote wraps raw text but never a FEEL expression', async () => {
    const path = await workbook(
      table(
        [['x', 'integer']],
        [
          ['> 1', 'EXPRESS'],
          ['> 2', 'upper case(name)'],
        ],
      ),
    );
    const c = loadConfig({ overrides: { outputEntries: { autoQuote: true } } });
    const [model] = await parseWorkbook(path, c);
    expect(model.decisions[0].rules.map((r) => r.outputEntries[0])).toEqual([
      '"EXPRESS"',
      'upper case(name)',
    ]);
  });
});

describe('DRD references and generated ids', () => {
  it.each([
    ['for x in a, y in x return x+y', ['a']],
    ['some x in xs satisfies x>0', ['xs']],
    ['{a: source, b: a + delta}', ['source', 'delta']],
    ['function(foo, bar) foo * baz', ['baz']],
    ['xs[item > 1]', ['xs']],
    ['x + (for x in xs return x)', ['x', 'xs']],
  ])('links only free names in %s', (expr, expected) => {
    expect([...feelNames(expr, 'expression')]).toEqual(expected);
  });

  it('reserves generated expression, entry and rule ids throughout the document', async () => {
    const path = await workbook(
      table(
        [['a', 'integer']],
        [['-', '1', '2', '3']],
        [
          ['a_expression', 'integer'],
          ['a_1', 'integer'],
          ['rule_1', 'integer'],
        ],
      ),
    );
    const [model] = await parseWorkbook(path, cfg);
    const xml = await buildDmn(model, cfg);
    const ids = [...xml.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect((await reparse(xml)).warnings).toEqual([]);
  });
});

it('keeps invocation arguments but excludes function names from DRD links', () => {
  expect([...feelNames('sum(items) + count(lines)', 'expression')]).toEqual(['items', 'lines']);
});
it.each(['/* note */ 9', '// note\n9'])(
  'checks the literal type after comments (case %#)',
  (text) => {
    expect(validateEntry(text, 'string', 'expression', cfg)).toMatch(/quoted string/);
  },
);
