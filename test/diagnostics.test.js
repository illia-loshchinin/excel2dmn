import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDiagnostics, DIAGNOSTICS_VERSION } from '../src/diagnostics.js';
import { ConversionError } from '../src/errors.js';
import { loadConfig } from '../src/config.js';

const bin = new URL('../bin/excel2dmn.js', import.meta.url).pathname;
const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const runtime = { node: '0.0.0', platform: 'test', arch: 'test' };

describe('buildDiagnostics', () => {
  it('records versions, options and the non-default config only', () => {
    const config = loadConfig({
      overrides: { platform: 'camunda8', output: { outDir: '/home/me/secret project' } },
    });
    const d = buildDiagnostics({
      version: '9.9.9',
      options: { platform: 'camunda8', analyze: true, pretty: false, outDir: '/home/me/x' },
      config,
      runtime,
    });
    expect(d.diagnosticsVersion).toBe(DIAGNOSTICS_VERSION);
    expect(d.tool).toEqual({ name: 'excel2dmn', version: '9.9.9' });
    expect(d.runtime).toEqual(runtime);
    expect(d.command).toEqual({ flags: ['analyze', 'noPretty'], platform: 'camunda8' });
    expect(d.config).toEqual({ platform: 'camunda8', output: { outDir: '<path>' } });
    expect(JSON.stringify(d)).not.toContain('/home/me');
  });

  it('omits unsupported config fields at every level without changing the user config', () => {
    const config = loadConfig({
      overrides: { privateNote: 'secret', output: { token: 'secret', format: false } },
    });
    const report = buildDiagnostics({ version: '1.0.0', config, runtime });
    expect(report.config).toEqual({ output: { format: false } });
    expect(config.output.token).toBe('secret');
  });

  it('describes failed sheets with their locations and ok sheets by shape, not content', () => {
    const d = buildDiagnostics({
      version: '1.0.0',
      runtime,
      results: [
        {
          sheet: 'Rates DMN',
          decisionId: 'RATES',
          warnings: [{ message: 'zero inputs' }],
          model: {
            decisions: [
              {
                hitPolicy: 'FIRST',
                inputs: [{ typeRef: 'string', label: 'Customer', expression: 'customer' }],
                outputs: [{ typeRef: 'integer' }],
                rules: [{ inputEntries: ['"VIP"'], outputEntries: ['10'] }, {}],
              },
            ],
          },
        },
      ],
      problems: [
        {
          sheet: 'Bad DMN',
          error: new ConversionError([{ message: "unknown typeRef 'x'", location: 'Bad DMN!D3' }]),
        },
        { sheet: 'Worse DMN', error: new Error('boom') },
      ],
    });
    expect(d.outcome).toEqual({ converted: 1, failed: 2 });
    expect(d.sheets[0]).toEqual({
      sheet: 'Rates DMN',
      status: 'ok',
      decisionId: 'RATES',
      shape: { hitPolicy: 'FIRST', inputTypes: ['string'], outputTypes: ['integer'], rules: 2 },
      warnings: [{ message: 'zero inputs' }],
    });
    expect(d.sheets[1].problems).toEqual([
      { message: "unknown typeRef 'x'", location: 'Bad DMN!D3' },
    ]);
    expect(d.sheets[2].problems).toEqual([{ message: 'boom' }]);
    expect(JSON.stringify(d)).not.toContain('VIP');
    expect(JSON.stringify(d)).not.toContain('Customer');
  });

  it('redacts known paths in errors, warnings and analysis without corrupting other words', () => {
    const d = buildDiagnostics({
      version: '1.0.0',
      runtime,
      paths: [
        ['a', '<out-dir>'],
        ['a/[private].json', '<config>'],
      ],
      results: [
        {
          sheet: 'Rates DMN',
          warnings: [{ message: 'invalid data in a/[private].json' }],
          analysis: { findings: [{ check: 'gaps', severity: 'warn', message: 'data at a/file' }] },
        },
      ],
      problems: [
        {
          sheet: 'Bad DMN',
          error: new ConversionError([{ message: 'bad config a/[private].json' }]),
        },
      ],
    });
    expect(d.sheets[0].warnings[0].message).toBe('invalid data in <config>');
    expect(d.sheets[0].analysis[0].message).toBe('data at <out-dir>/file');
    expect(d.sheets[1].problems[0].message).toBe('bad config <config>');
  });

  it('records an error thrown before any outcome exists', () => {
    const d = buildDiagnostics({ version: '1.0.0', runtime, error: new Error('bad config') });
    expect(d.config).toBeNull();
    expect(d.outcome).toEqual({ converted: 0, failed: 0, error: 'bad config' });
  });
});

describe('convert --diagnostics', () => {
  const withDir = (fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'e2d-diag-'));
    try {
      return fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('writes a bundle for a successful conversion and keeps stdout clean', () =>
    withDir((dir) => {
      const target = join(dir, 'diag.json');
      const out = execFileSync(
        'node',
        [bin, fixture('shipping_rates_DMN.xlsx'), '--out-dir', dir, '--diagnostics', target],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      expect(out).not.toContain('diagnostics written');
      if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600);
      const d = JSON.parse(readFileSync(target, 'utf8'));
      expect(d.outcome).toEqual({ converted: 1, failed: 0 });
      expect(d.sheets[0].shape.rules).toBeGreaterThan(0);
      expect(JSON.stringify(d)).not.toContain(dir);
    }));

  it('still writes the bundle, with locations, when the conversion fails (exit code unchanged)', () =>
    withDir((dir) => {
      const target = join(dir, 'diag.json');
      const r = spawnSync(
        'node',
        [bin, fixture('broken_type.xlsx'), '--out-dir', dir, '--diagnostics', target],
        { encoding: 'utf8' },
      );
      expect(r.status).toBe(1);
      const d = JSON.parse(readFileSync(target, 'utf8'));
      expect(d.outcome).toEqual({ converted: 0, failed: 1 });
      expect(d.sheets[0].problems[0].location).toMatch(/!D3$/);
    }));

  it('writes a bundle when the run aborts before converting (invalid config)', () =>
    withDir((dir) => {
      const cfg = join(dir, 'bad.json');
      writeFileSync(cfg, '{"platform":"zeebe"}');
      const target = join(dir, 'diag.json');
      const r = spawnSync(
        'node',
        [bin, fixture('shipping_rates_DMN.xlsx'), '--config', cfg, '--diagnostics', target],
        { encoding: 'utf8' },
      );
      expect(r.status).not.toBe(0);
      const d = JSON.parse(readFileSync(target, 'utf8'));
      expect(d.outcome.error).toMatch(/Invalid platform/);
    }));

  it('does not write anything unless asked', () =>
    withDir((dir) => {
      execFileSync('node', [bin, fixture('shipping_rates_DMN.xlsx'), '--out-dir', dir], {
        stdio: 'ignore',
      });
      expect(existsSync(join(dir, 'diagnostics.json'))).toBe(false);
    }));

  it('refuses to overwrite the input workbook but still converts', () =>
    withDir((dir) => {
      const input = join(dir, 'rules_DMN.xlsx');
      writeFileSync(input, readFileSync(fixture('shipping_rates_DMN.xlsx')));
      const before = readFileSync(input);
      const r = spawnSync('node', [bin, input, '--out-dir', dir, '--diagnostics', input], {
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(r.stderr).toMatch(/refusing to overwrite the input workbook/);
      expect(readFileSync(input).equals(before)).toBe(true);
    }));

  it.each([
    ['symlink', symlinkSync],
    ['hard link', linkSync],
  ])('refuses a diagnostics target that is a %s to the input workbook', (_name, link) =>
    withDir((dir) => {
      const input = join(dir, 'rules_DMN.xlsx');
      writeFileSync(input, readFileSync(fixture('shipping_rates_DMN.xlsx')));
      const before = readFileSync(input);
      const target = join(dir, 'diag.json');
      link(input, target);
      const r = spawnSync('node', [bin, input, '--out-dir', dir, '--diagnostics', target], {
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(r.stderr).toMatch(/refusing to overwrite the input workbook/);
      expect(readFileSync(input).equals(before)).toBe(true);
    }),
  );

  it.each(['cfg.json', 'previous.json', 'result.dmn', 'result.model.json'])(
    'preserves existing files and generated outputs when diagnostics targets %s',
    (file) =>
      withDir((dir) => {
        writeFileSync(join(dir, 'cfg.json'), '{}');
        writeFileSync(join(dir, 'previous.json'), 'previous report');
        const r = spawnSync(
          'node',
          [
            bin,
            fixture('shipping_rates_DMN.xlsx'),
            '--config',
            'cfg.json',
            '--out',
            'result.dmn',
            '--json',
            '--diagnostics',
            file,
          ],
          { encoding: 'utf8', cwd: dir },
        );
        expect(r.status).toBe(0);
        expect(r.stderr).toMatch(/warning: could not write diagnostics/);
        expect(readFileSync(join(dir, 'cfg.json'), 'utf8')).toBe('{}');
        expect(readFileSync(join(dir, 'previous.json'), 'utf8')).toBe('previous report');
        expect(readFileSync(join(dir, 'result.dmn'), 'utf8')).toContain('<decision');
        expect(
          JSON.parse(readFileSync(join(dir, 'result.model.json'), 'utf8')).decisions,
        ).toHaveLength(1);
      }),
  );

  it('does not follow a dangling diagnostics symlink on an unsuccessful run', () =>
    withDir((dir) => {
      const missing = join(dir, 'destination.json');
      symlinkSync(missing, join(dir, 'diag.json'));
      const r = spawnSync('node', [bin, 'missing.xlsx', '--diagnostics', 'diag.json'], {
        encoding: 'utf8',
        cwd: dir,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/could not write diagnostics: target already exists/);
      expect(existsSync(missing)).toBe(false);
    }));

  it('redacts relative config paths in errors before a config was loaded', () =>
    withDir((dir) => {
      const cfg = './private[customer].json';
      const r = spawnSync(
        'node',
        [bin, fixture('shipping_rates_DMN.xlsx'), '--config', cfg, '--diagnostics', 'diag.json'],
        { encoding: 'utf8', cwd: dir },
      );
      expect(r.status).toBe(1);
      const text = readFileSync(join(dir, 'diag.json'), 'utf8');
      expect(JSON.parse(text).outcome.error).toContain('<config>');
      expect(text).not.toContain('private[customer]');
      expect(text).not.toContain(dir);
    }));

  it('redacts a configured relative output directory in the config and write errors', () =>
    withDir((dir) => {
      writeFileSync(join(dir, 'private[customer]'), 'blocking file');
      writeFileSync(
        join(dir, 'cfg.json'),
        JSON.stringify({
          output: { outDir: './private[customer]', fileNameTemplate: 'privateTemplate.dmn' },
        }),
      );
      const r = spawnSync(
        'node',
        [
          bin,
          fixture('shipping_rates_DMN.xlsx'),
          '--config',
          'cfg.json',
          '--diagnostics',
          'diag.json',
        ],
        { encoding: 'utf8', cwd: dir },
      );
      expect(r.status).toBe(1);
      const text = readFileSync(join(dir, 'diag.json'), 'utf8');
      expect(JSON.parse(text).sheets[0].problems[0].message).toContain('<out-dir>');
      expect(text).not.toContain('private[customer]');
      expect(text).not.toContain('privateTemplate');
    }));

  it('leaves local paths out of error messages (missing input)', () =>
    withDir((dir) => {
      const missing = join(dir, 'private-customer.xlsx');
      const target = join(dir, 'diag.json');
      spawnSync('node', [bin, missing, '--diagnostics', target], { encoding: 'utf8', cwd: dir });
      const text = readFileSync(target, 'utf8');
      expect(JSON.parse(text).outcome.error).toMatch(/<input>/);
      expect(text).not.toContain(dir);
    }));

  it('includes analysis findings and the analysis.failOn failure', () =>
    withDir((dir) => {
      const cfg = join(dir, 'cfg.json');
      writeFileSync(cfg, JSON.stringify({ analysis: { enabled: true, failOn: 'any' } }));
      const target = join(dir, 'diag.json');
      const r = spawnSync(
        'node',
        [
          bin,
          fixture('genuine_overlap.xlsx'),
          '--out-dir',
          dir,
          '--config',
          cfg,
          '--diagnostics',
          target,
        ],
        { encoding: 'utf8' },
      );
      expect(r.status).toBe(1);
      const d = JSON.parse(readFileSync(target, 'utf8'));
      expect(d.outcome.analysisFailures).toBeGreaterThan(0);
      expect(d.sheets[0].analysis.length).toBeGreaterThan(0);
      expect(d.sheets[0].analysis[0]).toHaveProperty('severity');
    }));
});
