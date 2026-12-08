import { describe, it, expect } from 'vitest';
import {
  deepMerge,
  DEFAULT_CONFIG,
  loadConfig,
  migrateConfig,
  CONFIG_VERSION,
} from '../src/config.js';
import { toNcNameId, colLetter } from '../src/ids.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('config', () => {
  it('deep-merges overrides over defaults', () => {
    const merged = deepMerge(DEFAULT_CONFIG, { hitPolicy: { default: 'FIRST' } });
    expect(merged.hitPolicy.default).toBe('FIRST');
    expect(merged.markers.id).toBe('id'); // untouched
  });
  it('renamed markers propagate', () => {
    const cfg = loadConfig({ overrides: { markers: { id: 'KEY' } } });
    expect(cfg.markers.id).toBe('KEY');
  });
  it('accepts the two valid platforms', () => {
    expect(loadConfig({ overrides: { platform: 'camunda7' } }).platform).toBe('camunda7');
    expect(loadConfig({ overrides: { platform: 'camunda8' } }).platform).toBe('camunda8');
  });
  it('rejects an unknown platform value', () => {
    expect(() => loadConfig({ overrides: { platform: 'c8' } })).toThrow(/Invalid platform/);
  });
  it('validates the merged config against schema/config.schema.json', () => {
    expect(() => loadConfig({ overrides: { header: { labelOffset: 'x' } } })).toThrow(
      /header\.labelOffset must be integer/,
    );
    expect(() => loadConfig({ overrides: { rules: { startOffset: -1 } } })).toThrow(
      /rules\.startOffset must be >= 0/,
    );
  });
  it('reports every invalid enumerated value at once, with the allowed values', () => {
    const bad = () => loadConfig({ overrides: { platform: 'zeebe', sheet: { match: 'fuzzy' } } });
    expect(bad).toThrow(/Invalid platform "zeebe" \(expected one of "camunda7", "camunda8"\)/);
    expect(bad).toThrow(/Invalid sheet\.match "fuzzy" \(expected one of "contains", "regex"/);
  });
  it('treats an empty config file as all defaults', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2d-cfg-'));
    writeFileSync(join(dir, 'c.json'), '  \n');
    expect(loadConfig({ configPath: join(dir, 'c.json') })).toEqual(loadConfig({ cwd: dir }));
    rmSync(dir, { recursive: true, force: true });
  });
  it('rejects a Camunda 8 config whose fallback hit policy C8 does not support', () => {
    const c8 = (hp) =>
      loadConfig({ overrides: { platform: 'camunda8', hitPolicy: { default: hp } } });
    expect(() => c8('PRIORITY')).toThrow(/not supported by Camunda 8/);
    expect(() => c8('OUTPUT ORDER')).toThrow(/not supported by Camunda 8/);
    expect(c8('FIRST').hitPolicy.default).toBe('FIRST');
    // Camunda 7 still allows them.
    expect(
      loadConfig({ overrides: { hitPolicy: { default: 'PRIORITY' } } }).hitPolicy.default,
    ).toBe('PRIORITY');
  });
});

describe('config versioning', () => {
  const withFile = (json, fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'e2d-cfgver-'));
    try {
      writeFileSync(join(dir, 'c.json'), typeof json === 'string' ? json : JSON.stringify(json));
      return fn(join(dir, 'c.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('defaults carry the current configVersion', () => {
    expect(CONFIG_VERSION).toBe(1);
    expect(DEFAULT_CONFIG.configVersion).toBe(CONFIG_VERSION);
    expect(loadConfig().configVersion).toBe(CONFIG_VERSION);
  });
  it('still loads configs written before configVersion existed (backward compatibility)', () => {
    const warnings = [];
    const cfg = withFile({ platform: 'camunda8' }, (configPath) =>
      loadConfig({ configPath, onWarning: (m) => warnings.push(m) }),
    );
    expect(cfg.platform).toBe('camunda8');
    expect(cfg.configVersion).toBe(1);
    expect(warnings).toEqual([]);
  });
  it('accepts an explicit current configVersion without warnings', () => {
    const warnings = [];
    withFile({ configVersion: 1, platform: 'camunda8' }, (configPath) =>
      loadConfig({ configPath, onWarning: (m) => warnings.push(m) }),
    );
    expect(warnings).toEqual([]);
  });
  it('refuses a config from a newer release, so a rollback fails loudly instead of misreading it', () => {
    withFile({ configVersion: CONFIG_VERSION + 1 }, (configPath) => {
      expect(() => loadConfig({ configPath })).toThrow(
        new RegExp(`configVersion ${CONFIG_VERSION + 1}, but this excel2dmn understands up to 1`),
      );
    });
  });
  it('rejects an invalid configVersion', () => {
    for (const bad of [0, -1, 1.5, '1', null]) {
      withFile({ configVersion: bad }, (configPath) => {
        expect(() => loadConfig({ configPath })).toThrow(/configVersion must be an integer >= 1/);
      });
    }
  });
  it('migrates older versions step by step, in memory, with a warning', () => {
    const migrations = [
      { from: 1, migrate: (c) => ({ ...c, renamed: c.old }) },
      { from: 2, migrate: (c) => ({ ...c, final: true }) },
    ];
    const out = migrateConfig({ old: 'x' }, { current: 3, migrations });
    expect(out).toEqual({ old: 'x', renamed: 'x', final: true, configVersion: 3 });
    expect(migrateConfig({ configVersion: 2 }, { current: 3, migrations })).toEqual({
      configVersion: 3,
      final: true,
    });
  });
  it('fails clearly when a migration step is missing', () => {
    expect(() => migrateConfig({}, { current: 2, migrations: [] })).toThrow(
      /No migration from configVersion 1 to 2/,
    );
  });
  it('returns the same object when nothing needs migrating', () => {
    const cfg = { configVersion: CONFIG_VERSION };
    expect(migrateConfig(cfg)).toBe(cfg);
  });
});

describe('ids', () => {
  it('folds diacritics to UPPER_SNAKE', () => {
    expect(toNcNameId('Zürich Süd')).toBe('ZURICH_SUD');
    expect(toNcNameId('SHIPPING_RATES')).toBe('SHIPPING_RATES');
    expect(toNcNameId('Obsługi blokady')).toBe('OBSLUGI_BLOKADY');
  });
  it('maps column index to letter', () => {
    expect(colLetter(1)).toBe('A');
    expect(colLetter(19)).toBe('S');
    expect(colLetter(27)).toBe('AA');
  });
});
