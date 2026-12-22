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
  for (const { id, sheets, overrides, cases } of [shipping, feel(platform)]) {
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
