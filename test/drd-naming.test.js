// In-process tests of linking, the Camunda 7 rewrite and import naming (§3.7). The e2e suite
// covers the same behavior through the CLI; these run in the test process so coverage sees them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { convert, importDmn, loadConfig } from '../src/index.js';
import { feelNames, feelRefs, spliceText } from '../src/feel-validate.js';
import { decisionSheet, readWorkbook, tempDir, writeWorkbook } from './e2e/helpers.js';

let tmp;
beforeEach(() => (tmp = tempDir('e2d-drd-unit-')));
afterEach(() => tmp.cleanup());

const table = (
  id,
  inputs,
  outputs,
  rows = [[null, ...inputs.map(() => '-'), ...outputs.map(() => '1')]],
) =>
  decisionSheet(
    [
      { marker: 'ID', name: id },
      ...inputs.map((name) => ({ marker: 'input', name, type: 'integer', label: name })),
      ...outputs.map((name) => ({ marker: 'output', name, type: 'integer', label: name })),
    ],
    rows,
  );
const literal = (id, variable, text) =>
  decisionSheet(
    [
      { marker: 'ID', name: id },
      { marker: 'expression', name: variable, type: 'integer' },
    ],
    [[null, text]],
  );

async function run(sheets, platform = 'camunda7', extra = {}) {
  const book = await writeWorkbook(join(tmp.dir, 'b_DMN.xlsx'), sheets);
  const config = loadConfig({
    cwd: tmp.dir,
    overrides: {
      platform,
      drd: { autoLink: true },
      output: { outDir: join(tmp.dir, platform) },
      ...extra,
    },
  });
  const r = await convert(book, { config });
  const errors = r.problems.map((p) => p.error.message).join('\n');
  const xml = (file) => readFileSync(join(tmp.dir, platform, file), 'utf8');
  const texts = (file) =>
    [...xml(file).matchAll(/<inputExpression[^>]*>\s*<text>([^<]*)<\/text>/g)].map((m) => m[1]);
  return { ...r, errors, xml, texts, config };
}

describe('feelRefs / spliceText', () => {
  it('finds free path heads with their member, marks calls and skips locals', () => {
    const refs = feelRefs('for x in xs return x + PAIR.a + f(SEASON)', 'expression');
    expect(refs.map((r) => [r.name, r.member?.name ?? null, r.call])).toEqual([
      ['xs', null, false],
      ['PAIR', 'a', false],
      ['f', null, true],
      ['SEASON', null, false],
    ]);
    expect(feelRefs('a +', 'expression')).toEqual([]);
    expect([...feelNames('{ k: 1, v: k + z }', 'expression')]).toEqual(['z']);
  });
  it('splices edits from the end so earlier offsets stay valid', () => {
    expect(
      spliceText('A + B', [
        { from: 0, to: 1, text: 'alpha' },
        { from: 4, to: 5, text: 'beta' },
      ]),
    ).toBe('alpha + beta');
  });
});

describe('linking and the Camunda 7 rewrite', () => {
  const sheets = (useInput) => ({
    'Pair DMN': table('PAIR', ['k'], ['a', 'b']),
    'One DMN': table('ONE', ['k'], ['one']),
    'Lit DMN': literal('LIT', 'v', 'k * 2'),
    'Use DMN': table('USE', [useInput], ['r']),
  });

  it('writes Camunda 8 names as they are and Camunda 7 names for C7', async () => {
    const input = 'PAIR.a + ONE + v';
    const c8 = await run(sheets(input), 'camunda8');
    expect(c8.errors).toBe('');
    expect(c8.texts('USE.dmn')).toContain(input);
    expect(c8.xml('USE.dmn')).toMatch(/requiredDecision href="#PAIR"/);
    const c7 = await run(sheets(input));
    expect(c7.errors).toBe('');
    expect(c7.texts('USE.dmn')).toContain('a + one + v');
    for (const id of ['PAIR', 'ONE', 'LIT'])
      expect(c7.xml('USE.dmn')).toContain(`requiredDecision href="#${id}"`);
  });

  it('rewrites a literal text that refers to another decision', async () => {
    const r = await run({
      'One DMN': table('ONE', ['k'], ['one']),
      'Lit DMN': literal('LIT', 'v', 'ONE * 2'),
    });
    expect(r.errors).toBe('');
    expect(r.xml('LIT.dmn')).toMatch(/<literalExpression[^>]*>\s*<text>one \* 2<\/text>/);
  });

  it.each([
    ['one', /referred to by its id: write 'ONE'/],
    ['ONE.one', /has one output, so its result is 'ONE' itself/],
    ['a', /write 'PAIR\.a'/],
    ['PAIR.c', /has no output 'c' — write one of 'PAIR\.a', 'PAIR\.b'/],
    ['LIT', /literal decision 'LIT' by its id[^\n]*write 'v'/],
  ])('rejects %s on both platforms', async (input, msg) => {
    for (const platform of ['camunda7', 'camunda8']) {
      const r = await run(sheets(input), platform);
      expect(r.errors).toMatch(msg);
    }
  });

  it('accepts a bare multi-output id on C8 only', async () => {
    expect((await run(sheets('PAIR'), 'camunda8')).errors).toBe('');
    expect((await run(sheets('PAIR'))).errors).toMatch(/all outputs of decision 'PAIR'/);
  });

  it('reports colliding Camunda 7 names, ambiguous names and cycles', async () => {
    const collide = {
      'A DMN': table('A', ['x'], ['score']),
      'B DMN': table('B', ['x'], ['score']),
      'S DMN': table('S', ['A + B'], ['ok']),
    };
    expect((await run(collide)).errors).toMatch(/'A' and 'B' would both be named 'score'/);
    // An output the consumer does not reference still enters its Camunda 7 context.
    const hidden = {
      'A DMN': table('A', ['x'], ['a', 'b']),
      'B DMN': table('B', ['x'], ['a', 'c']),
      'S DMN': table('S', ['A.a + B.c'], ['ok']),
    };
    expect((await run(hidden)).errors).toMatch(/'A' and 'B' would both be named 'a'/);
    expect((await run(hidden, 'camunda8')).errors).toBe('');
    expect((await run(collide, 'camunda8')).errors).toBe('');

    const ambiguous = {
      'A DMN': table('A', ['x'], ['score']),
      'B DMN': table('B', ['x'], ['score']),
      'S DMN': table('S', ['score'], ['ok']),
    };
    expect((await run(ambiguous)).errors).toMatch(/names more than one decision/);
    const twoValid = {
      'A DMN': table('A', ['x'], ['a']),
      'B DMN': literal('B', 'A', 'x + 1'),
      'S DMN': table('S', ['A'], ['ok']),
    };
    expect((await run(twoValid)).errors).toMatch(/names more than one decision \('A', 'B'\)/);

    const cycle = { 'A DMN': table('A', ['B'], ['a']), 'B DMN': table('B', ['A'], ['b']) };
    expect((await run(cycle)).errors).toMatch(/requirement cycle/);
  });

  it('checks all exports of required Camunda 7 decisions, including unused outputs', async () => {
    const sheets = (outputs) => ({
      'A DMN': table('A', ['k'], ['a', 'b']),
      'B DMN': table('B', ['k'], outputs),
      'Use DMN': table('USE', ['A.a + B.c'], ['r']),
    });
    const overlap = sheets(['a', 'c']);
    expect((await run(overlap)).errors).toMatch(/'A' and 'B' would both be named 'a'/);
    expect((await run(overlap, 'camunda8')).errors).toBe('');
    const disjoint = await run(sheets(['d', 'c']));
    expect(disjoint.errors).toBe('');
    expect(disjoint.texts('USE.dmn')).toContain('a + c');
  });

  it('rejects collisions in a transitive Camunda 7 requirement closure', async () => {
    const sheets = {
      'A DMN': table('A', ['k'], ['a', 'b']),
      'B DMN': table('B', ['A.b'], ['a', 'c']),
      'Use DMN': table('USE', ['B.c'], ['r']),
    };
    expect((await run(sheets)).errors).toMatch(/'A' and 'B' would both be named 'a'/);
    expect((await run(sheets, 'camunda8')).errors).toBe('');
    await expect(
      imported(
        HEAD() +
          dmnTable('A', 'k', ['a', 'b']) +
          dmnTable('B', 'b', ['a', 'c'], ['A']) +
          dmnTable('Use', 'c', ['r'], ['B']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/'a' has ambiguous required decision providers/);
  });

  it('refuses a Camunda 7 name that a local binding would capture', async () => {
    const sheets = (text) => ({
      'Price DMN': table('PRICE', ['k'], ['net']),
      'Lit DMN': literal('LIT', 'v', text),
    });
    for (const text of ['for net in [1, 2] return PRICE', '{ net: 1, r: PRICE }.r']) {
      expect((await run(sheets(text))).errors).toMatch(/named 'net', which the local name 'net'/);
      expect((await run(sheets(text), 'camunda8')).errors).toBe('');
    }
    // A local name that only shadows after the reference is fine.
    const ok = await run(sheets('for x in [PRICE] return x'));
    expect(ok.errors).toBe('');
    expect(ok.xml('LIT.dmn')).toMatch(/<text>for x in \[net\] return x<\/text>/);
  });

  it('rejects a free Camunda 7 output alias instead of rewriting into it', async () => {
    const r = await run({
      'Price DMN': table('PRICE', ['k'], ['net']),
      'Lit DMN': literal('LIT', 'v', 'PRICE + net'),
    });
    expect(r.errors).toMatch(/referred to by its id: write 'PRICE'/);
  });

  it('rejects uncertain implicit filter fields and keeps explicitly qualified ones local', async () => {
    const sheets = (text) => ({
      'Price DMN': table('PRICE', ['k'], ['net']),
      'Lit DMN': literal('LIT', 'v', text),
    });
    for (const platform of ['camunda7', 'camunda8']) {
      const bad = await run(sheets('count([{ PRICE:1 },{ PRICE:2 }][PRICE > 1])'), platform);
      expect(bad.errors).toMatch(/implicit local name/);
      const good = await run(
        sheets('PRICE + count([{ PRICE:1 },{ PRICE:2 }][item.PRICE > 1])'),
        platform,
      );
      expect(good.errors).toBe('');
      expect(good.xml('LIT.dmn')).toContain('item.PRICE');
    }
    const partial = await run({
      'Price DMN': table('PRICE', ['k'], ['partial']),
      'Lit DMN': literal('LIT', 'v', 'sum(for x in [1,2] return PRICE)'),
    });
    expect(partial.errors).toMatch(/local name 'partial'/);
  });

  it('prefers the id over an equal output name of another decision', async () => {
    const r = await run({
      'Price DMN': table('PRICE', ['k'], ['net']),
      'Other DMN': table('OTHER', ['k'], ['PRICE']),
      'Use DMN': table('USE', ['PRICE'], ['r']),
    });
    expect(r.errors).toBe('');
    expect(r.texts('USE.dmn')).toContain('net');
    expect(r.xml('USE.dmn')).not.toContain('requiredDecision href="#OTHER"');
  });

  it('links a call of a function-valued literal decision, never of a built-in', async () => {
    const fn = decisionSheet(
      [
        { marker: 'ID', name: 'DISCOUNT' },
        { marker: 'expression', name: 'discountFn', type: 'Any' },
      ],
      [[null, 'function(x) x * 0.9']],
    );
    const sheets = { 'Discount DMN': fn, 'Use DMN': table('USE', ['floor(discountFn(k))'], ['r']) };
    expect((await run(sheets)).errors).toMatch(/calls 'discountFn'[^\n]*Camunda 7 cannot do/);
    const r = await run(sheets, 'camunda8');
    expect(r.errors).toBe('');
    expect(r.xml('USE.dmn')).toContain('requiredDecision href="#DISCOUNT"');
    expect(r.texts('USE.dmn')).toContain('floor(discountFn(k))');
    const local = await run({
      'Discount DMN': fn,
      'Use DMN': table('USE', ['(function(discountFn) discountFn(k))(abs)'], ['r']),
    });
    expect(local.results.map((x) => x.path.split('/').pop()).sort()).toEqual([
      'DISCOUNT.dmn',
      'USE.dmn',
    ]);
  });

  it('keeps one file per sheet when linking is off', async () => {
    const r = await run(sheets('PAIR.a'), 'camunda7', { drd: { autoLink: false } });
    expect(r.results.map((x) => x.path.split('/').pop()).sort()).toEqual([
      'LIT.dmn',
      'ONE.dmn',
      'PAIR.dmn',
      'USE.dmn',
    ]);
  });
});

const HEAD = (attrs = '') =>
  `<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:modeler="http://camunda.org/schema/modeler/1.0" id="d" name="d" namespace="http://x"${attrs}>`;
const dmnTable = (id, input, outputs, requires = []) =>
  `<decision id="${id}" name="${id}">${requires
    .map(
      (r) =>
        `<informationRequirement id="ir_${id}_${r}"><requiredDecision href="#${r}"/></informationRequirement>`,
    )
    .join(
      '',
    )}<decisionTable id="t_${id}"><input id="i_${id}"><inputExpression id="e_${id}" typeRef="integer"><text>${input}</text></inputExpression></input>${outputs
    .map((o) => `<output id="o_${id}_${o}" name="${o}" typeRef="integer"/>`)
    .join('')}<rule id="r_${id}"><inputEntry id="u_${id}"><text>-</text></inputEntry>${outputs
    .map((o) => `<outputEntry id="v_${id}_${o}"><text>1</text></outputEntry>`)
    .join('')}</rule></decisionTable></decision>`;

async function imported(xml) {
  const config = loadConfig({ cwd: tmp.dir, overrides: { drd: { autoLink: true } } });
  const r = await importDmn(null, { xml, config, out: join(tmp.dir, 'in.xlsx') });
  const wb = await readWorkbook(r.path);
  const inputRow = (prefix) => Object.entries(wb).find(([n]) => n.startsWith(prefix))[1][1];
  return { ...r, inputRow };
}

describe('import writes references the workbook way', () => {
  it('turns Camunda 7 names into ID and ID.output', async () => {
    const r = await imported(
      HEAD() +
        dmnTable('one', 'k', ['o']) +
        dmnTable('Pair', 'k', ['a', 'b']) +
        dmnTable('Use', 'o + a', ['r'], ['one', 'Pair']) +
        '</definitions>',
    );
    expect(r.warnings).toEqual([]);
    expect(r.inputRow('Use')).toContain('ONE + PAIR.a');
  });

  it('turns a Camunda 8 id into the id the sheet will get', async () => {
    const r = await imported(
      HEAD(' modeler:executionPlatform="Camunda Cloud"') +
        dmnTable('price', 'k', ['net']) +
        dmnTable('B', 'price + 1', ['y'], ['price']) +
        '</definitions>',
    );
    expect(r.warnings).toEqual([]);
    expect(r.inputRow('B')).toContain('PRICE + 1');
  });

  it.each([
    ['for PRICE in [1, 2] return net', ['net']],
    ['for PRICE in [1, 2] return net', ['net', 'tax']],
    ['{ PRICE: 1, r: net }.r', ['net']],
  ])('refuses import rewriting %s when its target would be captured', async (input, outputs) => {
    await expect(
      imported(
        HEAD() +
          dmnTable('price', 'k', outputs) +
          dmnTable('Use', input, ['r'], ['price']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/captured by local name 'PRICE'/);
  });

  it('rejects capture in an imported literal before writing the workbook', async () => {
    await expect(
      imported(
        HEAD() +
          dmnTable('price', 'k', ['net']) +
          '<decision id="Use" name="Use"><informationRequirement id="ir">' +
          '<requiredDecision href="#price"/></informationRequirement>' +
          '<variable id="v" name="v" typeRef="Any"/><literalExpression id="le">' +
          '<text>for PRICE in [1, 2] return net</text></literalExpression></decision>' +
          '</definitions>',
      ),
    ).rejects.toThrow(/captured by local name 'PRICE'/);
  });

  it('refuses import without creating or replacing its output file', async () => {
    const xml =
      HEAD() +
      dmnTable('price', 'k', ['net']) +
      dmnTable('Use', 'for PRICE in [1, 2] return net', ['r'], ['price']) +
      '</definitions>';
    const path = join(tmp.dir, 'in.xlsx');
    await expect(imported(xml)).rejects.toThrow(/captured by local name 'PRICE'/);
    // List the folder rather than checking the path, which CodeQL reads as check-then-use.
    expect(readdirSync(tmp.dir)).not.toContain('in.xlsx');
    writeFileSync(path, 'existing content');
    await expect(imported(xml)).rejects.toThrow(/captured by local name 'PRICE'/);
    expect(readFileSync(path, 'utf8')).toBe('existing content');
  });

  it('preserves a safe Camunda 8 multi-output path and rejects capture of its head', async () => {
    const xml = (input) =>
      HEAD(' modeler:executionPlatform="Camunda Cloud"') +
      dmnTable('price', 'k', ['net', 'tax']) +
      dmnTable('Use', input, ['r'], ['price']) +
      '</definitions>';
    const r = await imported(xml('price.net + price.tax'));
    expect(r.warnings).toEqual([]);
    expect(r.inputRow('Use')).toContain('PRICE.net + PRICE.tax');
    await expect(imported(xml('for PRICE in [1, 2] return price.net'))).rejects.toThrow(
      /captured by local name 'PRICE'/,
    );
  });

  it('rejects capture in a Camunda 8 id normalization', async () => {
    await expect(
      imported(
        HEAD(' modeler:executionPlatform="Camunda Cloud"') +
          dmnTable('price', 'k', ['net']) +
          dmnTable('Use', 'for PRICE in [1, 2] return price', ['r'], ['price']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/captured by local name 'PRICE'/);
  });

  it('rejects collisions with existing free names or ambiguous providers', async () => {
    await expect(
      imported(
        HEAD() +
          dmnTable('price', 'k', ['net']) +
          dmnTable('Use', 'net + PRICE', ['r'], ['price']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/conflict with existing reference 'PRICE'/);
    await expect(
      imported(
        HEAD() +
          dmnTable('A', 'k', ['net']) +
          dmnTable('B', 'k', ['net']) +
          dmnTable('Use', 'net', ['r'], ['A', 'B']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/ambiguous required decision providers/);
  });

  it('allows a binding introduced after a rewritten reference', async () => {
    const r = await imported(
      HEAD() +
        dmnTable('price', 'k', ['net']) +
        dmnTable('Use', 'for PRICE in [net] return PRICE', ['r'], ['price']) +
        '</definitions>',
    );
    expect(r.warnings).toEqual([]);
    expect(r.inputRow('Use')).toContain('for PRICE in [PRICE] return PRICE');
  });

  it('rejects import with duplicate required Camunda 7 exports, even if unused', async () => {
    await expect(
      imported(
        HEAD() +
          dmnTable('A', 'k', ['a', 'b']) +
          dmnTable('B', 'k', ['a', 'c']) +
          dmnTable('Use', 'b + c', ['r'], ['A', 'B']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/'a' has ambiguous required decision providers/);
  });

  it('rejects an ambiguous implicit filter name during import', async () => {
    await expect(
      imported(
        HEAD() +
          dmnTable('price', 'k', ['net']) +
          dmnTable('Use', 'count([{ net:1 },{ net:2 }][net > 1])', ['r'], ['price']) +
          '</definitions>',
      ),
    ).rejects.toThrow(/implicit local name/);
  });

  it('keeps a typeRef declared on the literal expression itself', async () => {
    const r = await imported(
      HEAD() +
        `<decision id="G" name="G"><variable id="v" name="g"/><literalExpression id="le" typeRef="double"><text>1.5</text></literalExpression></decision>` +
        '</definitions>',
    );
    const [rows] = Object.values(await readWorkbook(r.path));
    const c = rows[0].indexOf('expression');
    expect(rows[2][c]).toBe('double');
  });

  it('warns about a requirement it cannot restore', async () => {
    const r = await imported(
      HEAD() +
        dmnTable('A', 'k', ['a']) +
        dmnTable('B', 'z', ['b'], ['A', 'gone']) +
        '</definitions>',
    );
    expect(r.warnings.join('\n')).toMatch(/requires 'GONE', which is missing or external/);
    expect(r.warnings.join('\n')).toMatch(/requires 'A' in the DMN, but none of its inputs/);
  });
});
