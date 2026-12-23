// Exercise the generated XML and the independently re-exported XML on the same engine.
// Only the original business inputs are supplied. The engine must evaluate both dependencies.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { convert, importDmn, loadConfig } from '../../src/index.js';
import { decisionSheet, INPUT_VARIABLE_LAYOUT, writeWorkbook } from '../e2e/helpers.js';

const shipping = {
  id: 'SHIPPING',
  overrides: { drd: { autoLink: true } },
  sheets: {
    'Zone DMN': decisionSheet(
      [
        { marker: 'id', name: 'ZONE' },
        { marker: 'input', name: 'country', type: 'string' },
        { marker: 'output', name: 'ZONE', type: 'string' },
      ],
      [
        [null, '"PL"', '"local"'],
        [null, 'not("PL")', '"abroad"'],
      ],
    ),
    'Gross DMN': decisionSheet(
      [
        { marker: 'id', name: 'GROSS' },
        { marker: 'expression', name: 'gross', type: 'double' },
      ],
      [[null, 'net * 1.25']],
    ),
    'Shipping DMN': decisionSheet(
      [
        { marker: 'id', name: 'SHIPPING' },
        { marker: 'input', name: 'ZONE', type: 'string' },
        { marker: 'input', name: 'gross', type: 'double' },
        { marker: 'output', name: 'result', type: 'string' },
      ],
      [
        [null, '"local"', '>= 100', '"free"'],
        [null, '"local"', '< 100', '"standard"'],
        [null, '"abroad"', '-', '"international"'],
      ],
    ),
  },
  cases: [
    { name: 'literal reaches threshold', input: { country: 'PL', net: 80 }, result: 'free' },
    { name: 'literal below threshold', input: { country: 'PL', net: 79 }, result: 'standard' },
    { name: 'zone changes outcome', input: { country: 'DE', net: 80 }, result: 'international' },
  ],
};

// A table with two outputs is referred to as `ID.output` in the workbook (Camunda 8 names);
// for Camunda 7 the converter writes the output name instead (§3.7).
const limits = {
  id: 'CHECK',
  overrides: { drd: { autoLink: true } },
  sheets: {
    'Limits DMN': decisionSheet(
      [
        { marker: 'policy', name: 'FIRST' },
        { marker: 'id', name: 'LIMITS' },
        { marker: 'input', name: 'tier', type: 'string' },
        { marker: 'output', name: 'min', type: 'integer' },
        { marker: 'output', name: 'max', type: 'integer' },
      ],
      [
        [null, null, '"gold"', '10', '100'],
        [null, null, '-', '1', '10'],
      ],
    ),
    'Check DMN': decisionSheet(
      [
        { marker: 'policy', name: 'FIRST' },
        { marker: 'id', name: 'CHECK' },
        { marker: 'input', name: 'amount >= LIMITS.min and amount <= LIMITS.max', type: 'boolean' },
        { marker: 'output', name: 'result', type: 'string' },
      ],
      [
        [null, null, 'true', '"ok"'],
        [null, null, '-', '"out of range"'],
      ],
    ),
  },
  cases: [
    { name: 'multi-output reference in range', input: { tier: 'gold', amount: 50 }, result: 'ok' },
    {
      name: 'multi-output reference out of range',
      input: { tier: 'basic', amount: 50 },
      result: 'out of range',
    },
  ],
};

// A literal decision whose result is a function: calling it links the two decisions (§3.7).
const discount = {
  id: 'PAY',
  overrides: { drd: { autoLink: true } },
  sheets: {
    'Discount DMN': decisionSheet(
      [
        { marker: 'id', name: 'DISCOUNT' },
        { marker: 'expression', name: 'discountFn', type: 'Any' },
      ],
      [[null, 'function(x) x * 0.5']],
    ),
    'Pay DMN': decisionSheet(
      [
        { marker: 'policy', name: 'FIRST' },
        { marker: 'id', name: 'PAY' },
        { marker: 'input', name: 'discountFn(amount)', type: 'double' },
        { marker: 'output', name: 'result', type: 'string' },
      ],
      [
        [null, null, '> 10', '"big"'],
        [null, null, '-', '"small"'],
      ],
    ),
  },
  cases: [
    { name: 'function-valued literal, above', input: { amount: 30 }, result: 'big' },
    { name: 'function-valued literal, below', input: { amount: 10 }, result: 'small' },
  ],
};

// Explicit item paths avoid ambiguous filter-local names while PRICE is linked outside.
const filterFields = {
  id: 'FILTERED',
  overrides: { drd: { autoLink: true } },
  sheets: {
    'Price DMN': decisionSheet(
      [
        { marker: 'id', name: 'PRICE' },
        { marker: 'input', name: 'k', type: 'integer' },
        { marker: 'output', name: 'net', type: 'integer' },
        { marker: 'output', name: 'tax', type: 'integer' },
      ],
      [[null, '-', '2', '4']],
    ),
    'Fee DMN': decisionSheet(
      [
        { marker: 'id', name: 'FEE' },
        { marker: 'input', name: 'k', type: 'integer' },
        { marker: 'output', name: 'fee', type: 'integer' },
        { marker: 'output', name: 'tip', type: 'integer' },
      ],
      [[null, '-', '3', '5']],
    ),
    'Filtered DMN': decisionSheet(
      [
        { marker: 'policy', name: 'FIRST' },
        { marker: 'id', name: 'FILTERED' },
        {
          marker: 'input',
          name: 'PRICE.net + FEE.fee + count([{ PRICE:1 },{ PRICE:2 }][item.PRICE > 1])',
          type: 'integer',
        },
        { marker: 'output', name: 'result', type: 'string' },
      ],
      [
        [null, null, '6', '"ok"'],
        [null, null, '-', '"wrong"'],
      ],
    ),
  },
  cases: [
    { name: 'qualified filter field and disjoint required exports', input: { k: 1 }, result: 'ok' },
  ],
};

function feel(platform) {
  // Camunda 7 binds the computed input to a named variable. Zeebe uses the FEEL placeholder.
  const c7 = platform === 'camunda7';
  return {
    id: 'LABEL',
    overrides: c7 ? INPUT_VARIABLE_LAYOUT : {},
    sheets: {
      'Label DMN': decisionSheet(
        [
          { marker: 'policy', name: 'FIRST' },
          { marker: 'id', name: 'LABEL' },
          { marker: 'input', name: 'quantity * 2', type: 'integer', inputVariable: 'units' },
          { marker: 'input', name: 'sku', type: 'string' },
          { marker: 'output', name: 'result', type: 'string' },
        ],
        [
          [null, null, c7 ? 'units > 10' : '? > 10', 'starts with(?, "a")', 'upper case(sku)'],
          [null, null, '-', '-', '"regular"'],
        ],
        { inputVariable: c7 },
      ),
    },
    cases: [
      { name: 'computed input and output', input: { quantity: 6, sku: 'abc' }, result: 'ABC' },
      { name: 'strict lower bound', input: { quantity: 5, sku: 'abc' }, result: 'regular' },
      { name: 'prefix differs', input: { quantity: 6, sku: 'xyz' }, result: 'regular' },
    ],
  };
}

export async function roundTripEntries(dir, platform) {
  const entries = [];
  for (const { id, sheets, overrides, cases } of [
    shipping,
    limits,
    filterFields,
    // Camunda 7 cannot call a function another decision returns: the converter refuses it there.
    ...(platform === 'camunda8' ? [discount] : []),
    feel(platform),
  ]) {
    const config = loadConfig({ cwd: dir, overrides: { platform, ...overrides } });
    const workbook = await writeWorkbook(join(dir, `${id}.xlsx`), sheets);
    const add = async (path, cfg, stage) => {
      const out = join(dir, `${id}-${stage}.dmn`);
      const { results, problems } = await convert(path, { config: cfg, out });
      assert.equal(problems.length, 0, problems.map((p) => p.error.message).join('\n'));
      assert.equal(results.length, Object.keys(sheets).length, `${id} lost decisions at ${stage}`);
      entries.push({
        dmn: out,
        cases: cases.map(({ name, input, result }) => ({
          decision: id,
          name,
          input,
          expect: platform === 'camunda7' ? [{ result }] : result,
        })),
      });
      return out;
    };
    const original = await add(workbook, config, 'original');
    const imported = await importDmn(original, { config, out: join(dir, `${id}-import.xlsx`) });
    assert.equal(imported.platform, platform);
    assert.deepEqual(imported.warnings, []);
    await add(imported.path, imported.config, 'roundtrip');
  }
  return entries;
}
