import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { linkModels, requirementWarnings, toWorkbookNames } from '../src/drd.js';
import { buildDmn, convert, loadConfig } from '../src/index.js';
import { decisionSheet, listFiles, parseDmn, tempDir, writeWorkbook } from './e2e/helpers.js';
import { roundTripEntries } from './engine/roundtrip.mjs';

const config = (platform) => loadConfig({ overrides: { platform, drd: { autoLink: true } } });
const c7 = config('camunda7');
const c8 = config('camunda8');
const table = (id, expression, ...names) => ({
  decisions: [{ id, inputs: [{ expression }], outputs: names.map((name) => ({ name })) }],
});
const amount = table('PRICE', 'units', 'amount');
const split = table('PRICE', 'units', 'net', 'tax');
const total = {
  decisions: [{ id: 'TOTAL', literalExpression: { variable: 'gross', text: 'amount * 1.2' } }],
};

// The workbook uses the Camunda 8 names on both platforms (§3.7); for Camunda 7 the generated
// DMN gets the Camunda 7 names (see test/drd-naming.test.js).
describe('decision requirements', () => {
  it.each([
    [c7, amount, 'PRICE'],
    [c8, amount, 'PRICE'],
    [c7, split, 'PRICE.net + PRICE.tax'],
    [c8, split, 'PRICE.net + PRICE.tax'],
    [c7, total, 'gross'],
    [c8, total, 'gross'],
  ])('links each provider once (case %#)', (cfg, provider, expression) => {
    const consumer = table('RESULT', expression, 'result');
    const { groups } = linkModels([consumer, provider], cfg);
    expect(groups).toHaveLength(1);
    expect(groups[0].root).toBe(consumer);
    expect(groups[0].requires.get('RESULT')).toEqual([provider.decisions[0].id]);
    expect(groups[0].problems).toEqual([]);
  });

  it.each([
    [c7, amount, 'amount', "write 'PRICE'"],
    [c8, amount, 'amount', "write 'PRICE'"],
    [c7, split, 'PRICE', "write one of 'PRICE.net', 'PRICE.tax'"],
    [c8, split, 'tax', "write 'PRICE.tax'"],
    [c8, total, 'TOTAL', "write 'gross'"],
  ])('suggests a valid replacement (case %#)', (cfg, provider, ref, hint) => {
    const consumer = table('RESULT', ref, 'result');
    const { groups } = linkModels([consumer, provider], cfg);
    expect(groups[0].problems[0].message).toContain(hint);
    expect(requirementWarnings([provider, consumer], cfg).join(' ')).toContain(
      'converting the template fails',
    );
  });

  it('rejects ambiguous references without silently choosing the first provider', () => {
    const { groups } = linkModels([amount, table('OTHER', 'x', 'amount'), total], c7);
    expect(groups.flatMap((g) => g.problems).map((p) => p.message)).toEqual([
      expect.stringContaining('more than one decision'),
    ]);
  });

  it('reports the full cycle on both sheets and leaves an independent group alone', () => {
    const back = {
      decisions: [{ id: 'TOTAL', literalExpression: { variable: 'gross', text: 'PRICE * 1.2' } }],
    };
    const { groups } = linkModels(
      [table('PRICE', 'gross', 'amount'), back, table('OTHER', 'x', 'y')],
      c7,
    );
    expect(groups[0].problems).toHaveLength(2);
    for (const problem of groups[0].problems)
      expect(problem.message).toContain('PRICE → TOTAL → PRICE');
    expect(groups[1].problems).toEqual([]);
  });

  it('distinguishes new, missing, disabled and unresolvable links on import', () => {
    const consumer = table('RESULT', 'PRICE', 'result');
    expect(requirementWarnings([amount, consumer], c7)[0]).toContain('does not require');
    consumer.__requires = ['PRICE', 'EXTERNAL'];
    expect(requirementWarnings([amount, consumer], c7)).toEqual([
      expect.stringContaining('missing or external'),
    ]);
    expect(requirementWarnings([amount, consumer], loadConfig({})).join(' ')).toContain(
      'autoLink is off',
    );
    consumer.decisions[0].inputs[0].expression = 'other';
    expect(requirementWarnings([amount, consumer], c7).join(' ')).toContain('none of its inputs');
    // An id that changes on conversion: import writes the reference as the id the sheet will get.
    const mixed = table('Price', 'x', 'price');
    const dependent = { ...table('RESULT', 'Price', 'result'), __requires: ['Price'] };
    toWorkbookNames([mixed, dependent], c8, 'camunda8');
    expect(dependent.decisions[0].inputs[0].expression).toBe('PRICE');
    expect(requirementWarnings([mixed, dependent], c8)).toEqual([]);
  });
});

describe('conversion through the public API', () => {
  let tmp;
  beforeEach(() => {
    tmp = tempDir('e2d-api-');
  });
  afterEach(() => tmp.cleanup());

  it.each(['camunda7', 'camunda8'])(
    'preserves dependencies after import on %s',
    async (platform) => {
      const entries = await roundTripEntries(tmp.dir, platform);
      expect(entries).toHaveLength(platform === 'camunda8' ? 10 : 8);
      for (const entry of entries) {
        const defs = await parseDmn(readFileSync(entry.dmn, 'utf8'));
        const decision = defs.drgElement.find((d) => d.id === entry.cases[0].decision);
        if (decision.id === 'SHIPPING') {
          expect(decision.informationRequirement.map((r) => r.requiredDecision.href)).toEqual([
            '#ZONE',
            '#GROSS',
          ]);
          expect(defs.drgElement.find((d) => d.id === 'GROSS').decisionLogic.text).toBe(
            'net * 1.25',
          );
        } else if (decision.id === 'PAY') {
          expect(decision.informationRequirement.map((r) => r.requiredDecision.href)).toEqual([
            '#DISCOUNT',
          ]);
        } else if (decision.id === 'CHECK') {
          expect(decision.informationRequirement.map((r) => r.requiredDecision.href)).toEqual([
            '#LIMITS',
          ]);
          expect(decision.decisionLogic.input[0].inputExpression.text).toBe(
            platform === 'camunda7'
              ? 'amount >= min and amount <= max'
              : 'amount >= LIMITS.min and amount <= LIMITS.max',
          );
        } else if (decision.id === 'FILTERED') {
          expect(decision.informationRequirement.map((r) => r.requiredDecision.href)).toEqual([
            '#PRICE',
            '#FEE',
          ]);
          expect(decision.decisionLogic.input[0].inputExpression.text).toBe(
            platform === 'camunda7'
              ? 'net + fee + count([{ PRICE:1 },{ PRICE:2 }][item.PRICE > 1])'
              : 'PRICE.net + FEE.fee + count([{ PRICE:1 },{ PRICE:2 }][item.PRICE > 1])',
          );
        } else {
          expect(decision.decisionLogic.input[0].inputVariable).toBe(
            platform === 'camunda7' ? 'units' : undefined,
          );
        }
      }
    },
  );

  it.each(['string', 'boolean'])('links a bare %s reference on a literal sheet', async (type) => {
    const source = decisionSheet(
      [
        { marker: 'id', name: 'SOURCE' },
        { marker: 'output', name: 'value', type },
      ],
      [[null, type === 'string' ? '"ok"' : 'true']],
    );
    const sink = decisionSheet(
      [
        { marker: 'id', name: 'COPY' },
        { marker: 'expression', name: 'copy', type },
      ],
      [[null, 'SOURCE']],
    );
    const file = await writeWorkbook(join(tmp.dir, 'book.xlsx'), {
      'Source DMN': source,
      'Copy DMN': sink,
    });
    const { results, problems } = await convert(file, { config: c7, write: false });
    expect(problems).toEqual([]);
    const defs = await parseDmn(results[0].xml);
    expect(defs.drgElement[1].informationRequirement[0].requiredDecision.href).toBe('#SOURCE');
    expect(defs.drgElement[1].decisionLogic.text).toBe('value'); // C7 name of SOURCE's result
    const disabled = loadConfig({ overrides: { types: { [type]: { allowExpressions: false } } } });
    expect(
      (await convert(file, { config: disabled, write: false })).problems.map((p) => p.sheet),
    ).toEqual(['Copy DMN']);
  });

  it('prevents a partially parsed workbook from silently losing links', async () => {
    const source = decisionSheet(
      [
        { marker: 'id', name: 'A' },
        { marker: 'expression', name: 'price', type: 'integer' },
      ],
      [[null, '1 +']],
    );
    const sink = decisionSheet(
      [
        { marker: 'id', name: 'B' },
        { marker: 'expression', name: 'total', type: 'integer' },
      ],
      [[null, 'price * 2']],
    );
    const file = await writeWorkbook(join(tmp.dir, 'broken.xlsx'), {
      'A DMN': source,
      'B DMN': sink,
    });
    const { results, problems } = await convert(file, { config: c7 });
    expect(results).toHaveLength(0);
    expect(problems[1].error.message).toMatch(/cannot infer/);
    expect(listFiles(tmp.dir)).toEqual(['broken.xlsx']);
  });

  it.each([
    [['MISSING'], /missing decision/],
    [['A'], /cycle/],
    [['A', 'A'], /duplicate requirement/],
  ])('rejects invalid API graphs (case %#)', async (requires, error) => {
    const model = { definitions: { id: 'defs' }, decisions: [{ id: 'A', requires }] };
    await expect(buildDmn(model, c7)).rejects.toThrow(error);
  });

  it('withholds the whole invalid group and writes the independent decision', async () => {
    const sheet = (id, input, output) =>
      decisionSheet(
        [
          { marker: 'id', name: id },
          { marker: 'input', name: input, type: 'integer' },
          { marker: 'output', name: output, type: 'integer' },
        ],
        [[null, '-', '1']],
      );
    const file = await writeWorkbook(join(tmp.dir, 'test.xlsx'), {
      'Price DMN': sheet('PRICE', 'units', 'amount'),
      'Total DMN': sheet('TOTAL', 'amount', 'total'),
      'Other DMN': sheet('OTHER', 'x', 'y'),
    });
    const { results, problems } = await convert(file, { config: c8 });
    expect(problems.map((p) => p.sheet)).toEqual(['Price DMN', 'Total DMN']);
    expect(problems[0].error.message).toContain('linked');
    expect(problems[1].error.message).toContain("write 'PRICE'");
    expect(results.map((r) => r.decisionId)).toEqual(['OTHER']);
    expect(listFiles(tmp.dir)).toEqual(['OTHER.dmn', 'test.xlsx']);
  });
});
