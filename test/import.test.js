import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  dmnToModels,
  modelsToWorkbook,
  parseWorkbook,
  buildDmn,
  loadConfig,
  importDmn,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (f) => join(here, 'fixtures', f);
const cfg = loadConfig({});

// Minimal Camunda 8 DMN: modeler execution-platform metadata + a C8-only `number` typeRef.
const C8_DMN = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:modeler="http://camunda.org/schema/modeler/1.0" id="definitions_D1" name="D1" namespace="http://camunda.org/schema/1.0/dmn" modeler:executionPlatform="Camunda Cloud" modeler:executionPlatformVersion="8.6.0">
  <decision id="D1" name="D1">
    <decisionTable id="D1_decisionTable">
      <input id="amount" label="Amount">
        <inputExpression id="amount_expression" typeRef="number"><text>amount</text></inputExpression>
      </input>
      <output id="ok" name="ok" typeRef="boolean" />
      <rule id="rule_1">
        <inputEntry id="amount_1"><text>&gt; 10</text></inputEntry>
        <outputEntry id="ok_1"><text>true</text></outputEntry>
      </rule>
    </decisionTable>
  </decision>
</definitions>`;

describe('reverse importer (dmn → xlsx)', () => {
  it('round-trips dmn → xlsx → dmn byte-identically', async () => {
    const golden = readFileSync(fx('shipping_rates.expected.dmn'), 'utf8');
    const models = await dmnToModels(golden, cfg);
    const out = join(tmpdir(), `rt-${Date.now()}.xlsx`);
    await modelsToWorkbook(models, cfg, out);
    const reModels = await parseWorkbook(out, cfg);
    const rebuilt = await buildDmn(reModels[0], cfg);
    expect(rebuilt).toBe(golden);
    rmSync(out, { force: true });
  });

  it('surfaces the detected platform on import (camunda8)', async () => {
    const { platform } = await importDmn('c8.dmn', { config: cfg, xml: C8_DMN, write: false });
    expect(platform).toBe('camunda8');
  });

  it('surfaces the detected platform on import (camunda7)', async () => {
    const golden = readFileSync(fx('shipping_rates.expected.dmn'), 'utf8');
    const { platform } = await importDmn('c7.dmn', { config: cfg, xml: golden, write: false });
    expect(platform).toBe('camunda7');
  });

  it('recovers hit policy and rule descriptions from DMN', async () => {
    const golden = readFileSync(fx('shipping_rates.expected.dmn'), 'utf8');
    const [model] = await dmnToModels(golden, cfg);
    const d = model.decisions[0];
    expect(d.hitPolicy).toBe('UNIQUE');
    expect(d.rules[0].description).toBe('standard EU parcel');
  });

  it('recovers allowed values from a DMN that has them', async () => {
    const avCfg = loadConfig({
      overrides: { header: { allowedValuesOffset: 3, labelOffset: 4 }, rules: { startOffset: 5 } },
    });
    const [srcModel] = await parseWorkbook(fx('allowed_values_DMN.xlsx'), avCfg);
    const xml = await buildDmn(srcModel, avCfg);
    const [model] = await dmnToModels(xml, cfg);
    expect(model.decisions[0].inputs.find((i) => i.expression === 'region').allowedValues).toBe(
      '"EU","US"',
    );
    expect(model.decisions[0].outputs[0].allowedValues).toBe('"BRONZE","SILVER","GOLD"');
  });

  it('writes the aggregator, positional entries and safe unique sheet names', async () => {
    const decision = (name, extra = {}) => ({
      id: 'D',
      name,
      hitPolicy: 'UNIQUE',
      aggregation: null,
      inputs: [
        { expression: 'amount', typeRef: 'integer' },
        { expression: 'amount', typeRef: 'integer' },
      ],
      outputs: [{ name: 'fee', typeRef: 'integer' }],
      rules: [
        { seq: 1, id: 'rule_1', row: 5, inputEntries: ['>= 10', '< 100'], outputEntries: ['1'] },
      ],
      ...extra,
    });
    const models = [
      decision('Rates: EU/US [v2]?*', { hitPolicy: 'COLLECT', aggregation: 'SUM' }),
      decision('Rules'),
      decision('rules'),
      decision('Very Long Shipping Rate Decision Name 2026'),
    ].map((d) => ({
      definitions: { id: 'defs', name: 'defs', namespace: 'urn:x' },
      decisions: [d],
    }));
    const out = join(tmpdir(), `e2d-import-names-${process.pid}.xlsx`);
    try {
      await modelsToWorkbook(models, cfg, out);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(out);
      expect(wb.worksheets.map((ws) => ws.name)).toEqual([
        'Rates_ EU_US _v2___ DMN',
        'Rules DMN',
        'rules DMN 2',
        'Very Long Shipping Rate Dec DMN',
      ]);
      const ws = wb.worksheets[0];
      expect(ws.getCell(3, 1).value).toBe('SUM'); // policy column, M + aggregatorOffset
      expect([ws.getCell(5, 4).value, ws.getCell(5, 5).value]).toEqual(['>= 10', '< 100']);
    } finally {
      rmSync(out, { force: true });
    }
  });
});

describe('import re-convert hint', () => {
  it('shell-quotes paths that are not safe to paste bare', async () => {
    const { shellQuote } = await import('../src/cli.js');
    expect(shellQuote('/tmp/out/rules.xlsx')).toBe('/tmp/out/rules.xlsx');
    expect(shellQuote('/tmp/my rules.xlsx')).toBe("'/tmp/my rules.xlsx'");
    expect(shellQuote("/tmp/it's;rm -rf.xlsx")).toBe("'/tmp/it'\\''s;rm -rf.xlsx'");
  });
});

describe('lossless import layout', () => {
  it('keeps labels and input variables when inserting an allowed-values row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2d-layout-'));
    try {
      const av = loadConfig({
        overrides: {
          header: { allowedValuesOffset: 3, labelOffset: 4 },
          rules: { startOffset: 5 },
        },
      });
      const [model] = await parseWorkbook(fx('allowed_values_DMN.xlsx'), av);
      const region = model.decisions[0].inputs.find((i) => i.expression === 'region');
      region.label = 'Region label';
      region.inputVariable = 'area';
      const xml = await buildDmn(model, av);
      const config = loadConfig({
        overrides: { header: { inputVariableOffset: 4 }, rules: { startOffset: 5 } },
      });
      const result = await importDmn(null, { xml, config, out: join(dir, 'layout.xlsx') });
      expect(result.config.header).toMatchObject({
        allowedValuesOffset: 3,
        labelOffset: 4,
        inputVariableOffset: 5,
      });
      expect(result.config.rules.startOffset).toBe(6);
      const [back] = await parseWorkbook(result.path, result.config);
      expect(back.decisions[0].inputs.find((i) => i.expression === 'region')).toMatchObject({
        inputVariable: 'area',
        label: 'Region label',
        allowedValues: '"EU","US"',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each([0, 1, 2, 3, 4])('rejects overlapping input variable row %i', (inputVariableOffset) => {
    expect(() => loadConfig({ overrides: { header: { inputVariableOffset } } })).toThrow(
      /header.inputVariableOffset/,
    );
  });
});
