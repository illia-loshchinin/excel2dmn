// Decision tables evaluated by the real Camunda engines (see run.mjs). Each scenario is a
// workbook built from `inputs`/`outputs`/`rules`; `cases` give the rows the engine must return.
//
// A case's `rows` is the list of result rows (output name -> value) — [] when no rule matches.
// run.mjs turns that into each engine's own shape: Camunda 7 returns the rows; Camunda 8 returns
// null / one value or object / a list, depending on the hit policy and the number of outputs.
//
// `platforms` (default: both engines) narrows a scenario to the engines that support it.

const SIZE = {
  id: 'SIZE_BANDS',
  inputs: [{ name: 'amount', type: 'integer' }],
  outputs: [{ name: 'band', type: 'string' }],
  rules: [
    ['< 10', '"SMALL"'],
    ['[10..100)', '"MEDIUM"'],
    ['>= 100', '"LARGE"'],
  ],
  cases: [
    { name: 'below the first bound', input: { amount: 9 }, rows: [{ band: 'SMALL' }] },
    { name: 'on a closed bound', input: { amount: 10 }, rows: [{ band: 'MEDIUM' }] },
    { name: 'just under an open bound', input: { amount: 99 }, rows: [{ band: 'MEDIUM' }] },
    { name: 'on an open bound', input: { amount: 100 }, rows: [{ band: 'LARGE' }] },
  ],
};

export const scenarios = [
  SIZE,

  {
    id: 'STRING_MATCHING',
    inputs: [
      { name: 'country', type: 'string' },
      { name: 'tier', type: 'string' },
    ],
    outputs: [{ name: 'fee', type: 'integer' }],
    rules: [
      ['"DE", "FR", "NL"', '"gold"', '0'],
      ['"DE", "FR", "NL"', null, '5'],
      ['not("US")', null, '10'],
      [null, null, '25'],
    ],
    policy: 'FIRST',
    cases: [
      {
        name: 'listed country, gold tier',
        input: { country: 'FR', tier: 'gold' },
        rows: [{ fee: 0 }],
      },
      {
        name: 'listed country, other tier (empty cell = any)',
        input: { country: 'DE', tier: 'basic' },
        rows: [{ fee: 5 }],
      },
      {
        name: 'negation matches another country',
        input: { country: 'PL', tier: 'gold' },
        rows: [{ fee: 10 }],
      },
      {
        name: 'negated value falls through to the catch-all',
        input: { country: 'US', tier: 'gold' },
        rows: [{ fee: 25 }],
      },
    ],
  },

  {
    id: 'BOOLEAN_FLAGS',
    inputs: [
      { name: 'member', type: 'boolean' },
      { name: 'express', type: 'boolean' },
    ],
    outputs: [{ name: 'label', type: 'string' }],
    rules: [
      ['true', 'true', '"member express"'],
      ['true', 'false', '"member standard"'],
      ['false', null, '"guest"'],
    ],
    cases: [
      {
        name: 'true / true',
        input: { member: true, express: true },
        rows: [{ label: 'member express' }],
      },
      {
        name: 'true / false',
        input: { member: true, express: false },
        rows: [{ label: 'member standard' }],
      },
      { name: 'false / any', input: { member: false, express: true }, rows: [{ label: 'guest' }] },
    ],
  },

  {
    id: 'DECIMALS',
    inputs: [{ name: 'weight', type: 'double' }],
    outputs: [{ name: 'surcharge', type: 'double' }],
    rules: [
      ['< 0.5', '0'],
      ['[0.5..2.5]', '1.75'],
      ['> 2.5', '4.5'],
    ],
    cases: [
      { name: 'light', input: { weight: 0.25 }, rows: [{ surcharge: 0 }] },
      { name: 'on the lower closed bound', input: { weight: 0.5 }, rows: [{ surcharge: 1.75 }] },
      { name: 'on the upper closed bound', input: { weight: 2.5 }, rows: [{ surcharge: 1.75 }] },
      { name: 'heavy', input: { weight: 2.6 }, rows: [{ surcharge: 4.5 }] },
    ],
  },

  {
    id: 'TWO_OUTPUTS',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [
      { name: 'method', type: 'string' },
      { name: 'days', type: 'integer' },
    ],
    rules: [
      ['< 50', '"STANDARD"', '5'],
      ['>= 50', '"EXPRESS"', '2'],
    ],
    cases: [
      { name: 'first rule', input: { amount: 10 }, rows: [{ method: 'STANDARD', days: 5 }] },
      { name: 'second rule', input: { amount: 60 }, rows: [{ method: 'EXPRESS', days: 2 }] },
    ],
  },

  {
    id: 'NO_MATCH',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name: 'band', type: 'string' }],
    rules: [
      ['< 10', '"SMALL"'],
      ['> 100', '"LARGE"'],
    ],
    cases: [
      { name: 'in the gap between the rules', input: { amount: 50 }, rows: [] },
      { name: 'a rule still matches', input: { amount: 5 }, rows: [{ band: 'SMALL' }] },
    ],
  },

  {
    id: 'FIRST_OVERLAP',
    policy: 'FIRST',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name: 'tag', type: 'string' }],
    rules: [
      ['>= 100', '"big"'],
      ['>= 10', '"medium"'],
      [null, '"any"'],
    ],
    cases: [
      { name: 'matches all three, first wins', input: { amount: 500 }, rows: [{ tag: 'big' }] },
      { name: 'matches two, first of them wins', input: { amount: 50 }, rows: [{ tag: 'medium' }] },
      { name: 'matches only the catch-all', input: { amount: 1 }, rows: [{ tag: 'any' }] },
    ],
  },

  {
    id: 'ANY_AGREEING',
    policy: 'ANY',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name: 'tag', type: 'string' }],
    rules: [
      ['>= 10', '"ok"'],
      ['>= 50', '"ok"'],
    ],
    cases: [
      {
        name: 'two rules match with the same output',
        input: { amount: 60 },
        rows: [{ tag: 'ok' }],
      },
    ],
  },

  {
    id: 'COLLECT_LIST',
    policy: 'COLLECT',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name: 'perk', type: 'string' }],
    rules: [
      ['>= 10', '"sticker"'],
      ['>= 50', '"mug"'],
      ['>= 100', '"bag"'],
    ],
    cases: [
      { name: 'none', input: { amount: 1 }, rows: [] },
      { name: 'one', input: { amount: 20 }, rows: [{ perk: 'sticker' }] },
      {
        name: 'all, in rule order',
        input: { amount: 150 },
        rows: [{ perk: 'sticker' }, { perk: 'mug' }, { perk: 'bag' }],
      },
    ],
  },

  {
    id: 'RULE_ORDER_LIST',
    policy: 'RULE ORDER',
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name: 'perk', type: 'string' }],
    rules: [
      ['>= 100', '"bag"'],
      ['>= 10', '"sticker"'],
    ],
    cases: [
      {
        name: 'rule order, not value order',
        input: { amount: 150 },
        rows: [{ perk: 'bag' }, { perk: 'sticker' }],
      },
    ],
  },

  ...[
    ['SUM', 'points', [{ points: 6 }]],
    ['MIN', 'points', [{ points: 1 }]],
    ['MAX', 'points', [{ points: 3 }]],
    ['COUNT', 'points', [{ points: 3 }]],
  ].map(([aggregator, name, rows]) => ({
    id: `COLLECT_${aggregator}`,
    policy: 'COLLECT',
    aggregator,
    inputs: [{ name: 'amount', type: 'integer' }],
    outputs: [{ name, type: 'integer' }],
    rules: [
      ['>= 0', '1'],
      ['>= 10', '2'],
      ['>= 100', '3'],
    ],
    cases: [{ name: `${aggregator} over three matching rules`, input: { amount: 150 }, rows }],
  })),
];

/** Shape of a decision's output as Camunda 8 (Zeebe) returns it, derived from the logical rows. */
export function camunda8Output(scenario, rows) {
  const shape = (row) => (scenario.outputs.length === 1 ? Object.values(row)[0] : row);
  // Zeebe's output for "no rule matched" is null for every policy, a COLLECT included.
  if (!rows.length) return null;
  const listPolicy = ['COLLECT', 'RULE ORDER', 'OUTPUT ORDER'].includes(scenario.policy);
  if (listPolicy && !scenario.aggregator) return rows.map(shape);
  return shape(rows[0]);
}
