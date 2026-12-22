// Config loading: built-in defaults <- excel2dmn.config.json <- --config <- CLI flags.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

/**
 * Version of the config file format this release understands. Bump it (and add a migration to
 * CONFIG_MIGRATIONS) whenever a change would make an older config mean something different.
 * Files without `configVersion` are version 1, so every config written before this key existed
 * keeps working.
 */
export const CONFIG_VERSION = 1;

/**
 * Upgrades from one config version to the next: `{ from: n, migrate(config) -> config }`.
 * Empty: version 1 is the first versioned format. `migrate` receives the user's config (not the
 * merged defaults) and returns the config in version `from + 1`.
 */
export const CONFIG_MIGRATIONS = Object.freeze([]);

export const DEFAULT_CONFIG = Object.freeze({
  configVersion: CONFIG_VERSION,
  sheet: { match: 'contains', value: 'DMN', caseInsensitive: true },
  // Default: 4-row header (marker/name/type/label), rules start at M+4.
  // To use allowed values, set allowedValuesOffset: 3 and labelOffset: 4 and
  // rules.startOffset: 5 — i.e. the allowed-values row sits ABOVE the label row.
  // Camunda 7's per-input `camunda:inputVariable` is read from its own header row when
  // inputVariableOffset is set (e.g. 4, with rules.startOffset: 5) — null = no such row.
  header: {
    scanRows: 5,
    nameOffset: 1,
    typeOffset: 2,
    labelOffset: 3,
    allowedValuesOffset: null,
    inputVariableOffset: null,
  },
  markers: {
    id: 'id',
    name: 'name',
    input: 'input',
    output: 'output',
    policy: 'policy',
    annotations: 'annotations',
    // Optional decision-level description (<decision><description>, Modeler "Documentation").
    description: 'description',
    // Literal-expression decision sheet: one column with this marker (§3.7).
    expression: 'expression',
    annotationSeparator: ' | ',
    caseInsensitive: true,
  },
  rules: {
    startOffset: 4,
    detectBy: 'input-output',
    stopOnEmptyRow: true,
    idTemplate: 'rule_<n>', // <n> = 1-based rule index; <row> = Excel row
    // Input cells equal to any of these mean "any" (irrelevant). '' = an empty cell.
    anyInputTokens: ['-', ''],
    // What an "any" input entry is emitted as. '' -> <text></text> (renders as "-" in Camunda).
    emitAnyInputAs: '',
  },
  identity: { sanitizeId: true, idCase: 'upper', collisionSuffix: '_' },
  hitPolicy: {
    default: 'UNIQUE',
    allowed: ['UNIQUE', 'FIRST', 'PRIORITY', 'ANY', 'COLLECT', 'RULE ORDER', 'OUTPUT ORDER'],
    aggregatorOffset: 2,
  },
  types: {
    // Canonical wildcard type keyword (matches Camunda 8's documented "Any"). Used as
    // the normalized spelling on reverse import; the legacy spellings below are still
    // accepted case-insensitively on input.
    anyKeyword: 'Any',
    // Aliases (matched case-insensitively) all meaning the untyped/"Any" type.
    // Camunda/DMN tools variously emit 'Any', 'none' or 'object' for untyped columns.
    anyAliases: ['any', 'none', 'object'],
    // What typeRef to write for an "any"/untyped column in the emitted DMN.
    // null/'' -> omit the typeRef attribute entirely (Camunda renders it as "Any").
    // A string (e.g. 'Any') -> emit typeRef="<value>". Use one of anyAliases so the
    // result still round-trips back to "any" on import.
    anyDmnPlaceholder: null,
    allowed: [
      'string',
      'boolean',
      'number',
      'integer', // Camunda numeric types
      'long',
      'double',
      'Any',
      'date',
      'time',
      'dateTime',
      'dayTimeDuration',
      'yearMonthDuration',
    ],
    // typeRefs validated with the numeric rules (NumericLiteral)
    numeric: ['number', 'integer', 'long', 'double'],
    // Camunda 8's type set has no integer/long/double — only 'number'. On C8 output the
    // other numeric typeRefs are normalized to this. null → emit them unchanged.
    camunda8NumericAlias: 'number',
    // Types Camunda's decision-table editor/engine supports (plus 'any' = untyped).
    camundaTypes: ['string', 'boolean', 'integer', 'long', 'double', 'date'],
    // What to do when a typeRef is valid DMN/FEEL but NOT a Camunda type (e.g. 'number',
    // 'time', 'dateTime', durations): 'warn' (default), 'error', or 'off'.
    nonCamundaTypeAction: 'error',
    syntaxOnly: ['date', 'time', 'dateTime', 'dayTimeDuration', 'yearMonthDuration'],
    number: { allowExpressions: true },
    string: { allowExpressions: true },
    boolean: { allowExpressions: true },
  },
  validation: { feel: { mode: 'all-inputs', failFast: false }, enforceAllowedValues: false },
  outputEntries: { requireQuotes: true, autoQuote: false },
  // Target platform: 'camunda7' (DMN 1.3 + camunda: extension attrs, the default)
  // or 'camunda8' (Zeebe/SaaS: modeler execution-platform metadata, no camunda: attrs).
  platform: 'camunda7',
  // Camunda 7 extension attributes emitted on <decision>.
  camunda: { historyTimeToLive: 'P180D', versionTag: null },
  // Camunda 8 modeler metadata emitted on <definitions> when platform === 'camunda8'.
  camunda8: { executionPlatform: 'Camunda Cloud', executionPlatformVersion: '8.6.0' },
  output: {
    namespace: 'http://camunda.org/schema/1.0/dmn',
    expressionLanguage: 'https://www.omg.org/spec/DMN/20191111/FEEL/',
    typeLanguage: 'https://www.omg.org/spec/DMN/20191111/FEEL/',
    namespaceStyle: 'default',
    shape: { x: 160, y: 100, width: 180, height: 80 },
    format: true,
    outDir: null,
    fileNameTemplate: '<decisionId>.dmn',
    writeModelJson: false,
  },
  analysis: {
    enabled: false,
    checks: ['overlap', 'duplicate', 'shadowed', 'gaps'],
    failOn: 'none',
    format: 'text',
    gapsMaxCombos: 100000,
  },
  // Decision requirements (§3.7): a decision whose input refers to another sheet's result (its
  // output name, decision id or expression variable) requires it, and linked sheets are written
  // as one DRD file. false → every sheet is its own file, with no requirements.
  drd: { autoLink: false },
});

function isObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

/** Hit policies Camunda 8 does not implement (it supports UNIQUE/ANY/FIRST/RULE ORDER/COLLECT). */
export const C8_UNSUPPORTED_HIT_POLICIES = ['PRIORITY', 'OUTPUT ORDER'];

/**
 * Whether a typeRef denotes the untyped ("Any") type. Matches any of
 * `cfg.types.anyAliases` case-insensitively (plus the canonical `anyKeyword`).
 * Returns false for empty/missing values so "missing typeRef" stays an error.
 */
export function isAnyType(typeRef, cfg) {
  if (!typeRef) return false;
  const aliases = cfg.types.anyAliases || [cfg.types.anyKeyword];
  const set = new Set([cfg.types.anyKeyword, ...aliases].map((t) => String(t).toLowerCase()));
  return set.has(String(typeRef).toLowerCase());
}

/** Deep-merge plain objects (arrays and scalars are replaced, not merged). */
export function deepMerge(base, override) {
  if (!isObject(override)) return override === undefined ? base : override;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(override)) {
    // guard against prototype pollution from untrusted config JSON
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = isObject(v) && isObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}

let validateSchema;
/** ajv validator for schema/config.schema.json, compiled on first use. */
function configValidator() {
  if (!validateSchema) {
    const schema = JSON.parse(
      readFileSync(new URL('../schema/config.schema.json', import.meta.url), 'utf8'),
    );
    const Ajv = Ajv2020.default || Ajv2020;
    validateSchema = new Ajv({ allErrors: true, allowUnionTypes: true, verbose: true }).compile(
      schema,
    );
  }
  return validateSchema;
}

/** Throw one error listing every schema violation as "<key.path> <message>" (spec §7.1). */
function assertValidConfig(cfg, source) {
  const validate = configValidator();
  if (validate(cfg)) return;
  const problems = validate.errors.map((e) => {
    const key = e.instancePath.slice(1).replace(/\//g, '.') || 'config';
    // ajv's enum message omits both the value and the choices; name them so the fix is obvious.
    if (e.keyword === 'enum')
      return `  Invalid ${key} ${JSON.stringify(e.data)} (expected one of ${e.params.allowedValues.map((v) => JSON.stringify(v)).join(', ')})`;
    return `  ${key} ${e.message}`;
  });
  throw new Error(`Invalid config${source ? ` ${source}` : ''}:\n${problems.join('\n')}`);
}

/**
 * Key paths in `user` that the defaults do not define (typos such as `platfrom`).
 * Only objects present in the defaults are descended into; a top-level `$schema`
 * (editor hint) is allowed.
 */
export function unknownConfigKeys(user, defaults = DEFAULT_CONFIG, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(user)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (!prefix && k === '$schema') continue;
    if (!Object.hasOwn(defaults, k)) out.push(path);
    else if (isObject(v) && isObject(defaults[k]))
      out.push(...unknownConfigKeys(v, defaults[k], path));
  }
  return out;
}

/**
 * Bring a user's config file up to `current`. A newer file is refused rather than guessed at: after
 * rolling excel2dmn back, a config written by a newer release must fail loudly, not silently
 * mean something else.
 */
export function migrateConfig(
  fileConfig,
  { source = 'config', current = CONFIG_VERSION, migrations = CONFIG_MIGRATIONS } = {},
) {
  const version = Object.hasOwn(fileConfig, 'configVersion') ? fileConfig.configVersion : 1;
  if (!Number.isInteger(version) || version < 1)
    throw new Error(`Invalid ${source}:\n  configVersion must be an integer >= 1`);
  if (version > current)
    throw new Error(
      `${source} has configVersion ${version}, but this excel2dmn understands up to ${current}. ` +
        `Upgrade excel2dmn, or set configVersion to ${current} if the file does not use newer options.`,
    );
  let migrated = fileConfig;
  for (let from = version; from < current; from++) {
    const step = migrations.find((m) => m.from === from);
    if (!step) throw new Error(`No migration from configVersion ${from} to ${from + 1}`);
    migrated = step.migrate(migrated);
  }
  return migrated === fileConfig ? fileConfig : { ...migrated, configVersion: current };
}

const warnToStderr = (msg) => console.error(`warning: ${msg}`);

/**
 * Resolve the effective config.
 * @param {object} opts
 * @param {string} [opts.configPath] explicit --config file
 * @param {string} [opts.cwd] working directory (for the default config file)
 * @param {object} [opts.overrides] CLI-derived overrides (highest precedence)
 * @param {(msg:string)=>void} [opts.onWarning] receives non-fatal notes such as unknown keys
 *   (default: printed to stderr)
 */
export function loadConfig({
  configPath,
  cwd = process.cwd(),
  overrides = {},
  onWarning = warnToStderr,
} = {}) {
  let fileConfig = {};
  const path = configPath || resolve(cwd, 'excel2dmn.config.json');
  const fromFile = Boolean(configPath || existsSync(path));
  if (fromFile) {
    try {
      const text = readFileSync(path, 'utf8');
      // An empty (or whitespace-only) file means "all defaults" (spec §7.1).
      fileConfig = text.trim() ? JSON.parse(text) : {};
    } catch (err) {
      throw new Error(`Failed to read config ${path}: ${err.message}`);
    }
    // Checked before merging: deepMerge would spread a string or null into an object.
    if (!isObject(fileConfig))
      throw new Error(`Invalid config ${path}:\n  config must be a JSON object`);
    const migrated = migrateConfig(fileConfig, { source: path });
    if (migrated !== fileConfig) {
      onWarning(
        `${path} uses configVersion ${fileConfig.configVersion ?? 1}; ` +
          `migrated in memory to ${migrated.configVersion} (update the file to silence this)`,
      );
      fileConfig = migrated;
    }
    // Unknown keys are ignored, so a typo would silently fall back to the default (spec §7.1).
    for (const key of unknownConfigKeys(fileConfig))
      onWarning(`unknown config key "${key}" in ${path} (ignored)`);
  }
  const merged = deepMerge(deepMerge(DEFAULT_CONFIG, fileConfig), overrides);
  assertValidConfig(merged, fromFile ? path : null);
  // Header cells must not overwrite each other or the first business rule on import.
  const occupied = new Map([[0, 'marker row']]);
  for (const [key, row] of Object.entries(merged.header)) {
    if (!Object.hasOwn(DEFAULT_CONFIG.header, key) || !key.endsWith('Offset') || row == null)
      continue;
    if (occupied.has(row))
      throw new Error(`Invalid config: header.${key} overlaps ${occupied.get(row)}`);
    if (row >= merged.rules.startOffset)
      throw new Error(`Invalid config: header.${key} must precede rules.startOffset`);
    occupied.set(row, `header.${key}`);
  }
  if (merged.sheet.match === 'regex') {
    try {
      new RegExp(merged.sheet.value, 'i');
    } catch (err) {
      throw new Error(
        `Invalid config ${fromFile ? path : '(defaults)'}:\n  sheet.value is not a valid regular expression (${err.message})`,
      );
    }
  }
  const fallback = String(merged.hitPolicy.default).toUpperCase();
  if (merged.platform === 'camunda8' && C8_UNSUPPORTED_HIT_POLICIES.includes(fallback))
    throw new Error(
      `hitPolicy.default '${merged.hitPolicy.default}' is not supported by Camunda 8 (use COLLECT or RULE ORDER)`,
    );
  return merged;
}
