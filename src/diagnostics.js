// Opt-in diagnostics bundle for bug reports (`convert --diagnostics <file>`).
// Written only when asked, only to the path given, never sent anywhere. It records the tool and
// runtime versions, which options were used, the non-default config, and what the conversion found.
// Known paths are redacted. Messages can still quote cell values, so review before sharing.
import { DEFAULT_CONFIG } from './config.js';
import { diffConfig } from './init-config.js';

export const DIAGNOSTICS_VERSION = 1;

/** Config keys that can contain local paths. */
const PATH_KEYS = [
  ['output', 'outDir'],
  ['output', 'fileNameTemplate'],
];

// The config schema allows unknown keys. Never copy those into a support bundle.
function knownConfig(config, defaults) {
  const known = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (!Object.hasOwn(config, key)) continue;
    known[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? knownConfig(config[key], value)
        : config[key];
  }
  return known;
}

function redactConfig(config) {
  const diff = diffConfig(DEFAULT_CONFIG, knownConfig(config, DEFAULT_CONFIG));
  for (const [section, key] of PATH_KEYS) if (diff[section]?.[key]) diff[section][key] = '<path>';
  return diff;
}

/** Match complete path components, so a relative directory like "a" cannot corrupt other words. */
function pathRedactor(paths) {
  const labels = new Map(paths.filter(([path]) => path && path !== '.' && path !== '..'));
  if (!labels.size) return String;
  const alternatives = [...labels.keys()]
    .sort((a, b) => b.length - a.length)
    .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![\\w.-])(?:${alternatives.join('|')})(?![\\w.-])`, 'g');
  return (text) => String(text).replace(pattern, (path) => labels.get(path));
}

const problemList = (error, redact) =>
  Array.isArray(error?.problems)
    ? error.problems.map(({ message, location }) => ({
        message: redact(message),
        ...(location && { location }),
      }))
    : [{ message: redact(error?.message ?? String(error)) }];

function describeModel(model) {
  const decision = model?.decisions?.[0];
  if (!decision) return undefined;
  return {
    hitPolicy: decision.hitPolicy,
    inputTypes: (decision.inputs ?? []).map((i) => i.typeRef ?? null),
    outputTypes: (decision.outputs ?? []).map((o) => o.typeRef ?? null),
    rules: decision.rules?.length ?? 0,
  };
}

/**
 * @param {object} p
 * @param {string} p.version excel2dmn version
 * @param {object} [p.options] CLI options as parsed (values are not echoed except platform/hitPolicy)
 * @param {object} [p.config] effective config
 * @param {Array} [p.results] convert() results
 * @param {Array} [p.problems] convert() problems ({sheet, error})
 * @param {Error} [p.error] an error thrown before or instead of a conversion outcome
 * @param {Array<[string, string]>} [p.paths] local paths to replace with a label in messages
 * @param {number} [p.analysisFailures] analysis findings at analysis.failOn (the run exits 1 for them)
 * @param {{node:string, platform:string, arch:string}} [p.runtime]
 */
export function buildDiagnostics({
  version,
  options = {},
  config,
  results = [],
  problems = [],
  error,
  paths = [],
  analysisFailures = 0,
  runtime = { node: process.versions.node, platform: process.platform, arch: process.arch },
}) {
  const redact = pathRedactor(paths);
  // commander defaults `pretty` to true; only its negation is a choice the user made.
  const flags = Object.entries(options)
    .filter(([k, v]) => v === true && k !== 'pretty')
    .map(([k]) => k)
    .concat(options.pretty === false ? ['noPretty'] : [])
    .sort();
  return {
    diagnosticsVersion: DIAGNOSTICS_VERSION,
    tool: { name: 'excel2dmn', version },
    runtime,
    command: {
      flags,
      ...(options.platform && { platform: options.platform }),
      ...(options.hitPolicy && { hitPolicy: options.hitPolicy }),
    },
    config: config ? redactConfig(config) : null,
    outcome: {
      converted: results.length,
      failed: problems.length,
      ...(analysisFailures > 0 && { analysisFailures }),
      ...(error && { error: redact(error.message) }),
    },
    sheets: [
      ...results.map((r) => ({
        sheet: r.sheet,
        status: 'ok',
        decisionId: r.decisionId,
        shape: describeModel(r.model),
        warnings: (r.warnings ?? []).map(({ message, location }) => ({
          message: redact(message),
          ...(location && { location }),
        })),
        ...(r.analysis?.findings?.length && {
          analysis: r.analysis.findings.map(({ check, severity, message }) => ({
            check,
            severity,
            message: redact(message),
          })),
        }),
      })),
      ...problems.map((p) => ({
        sheet: p.sheet,
        status: 'failed',
        problems: problemList(p.error, redact),
      })),
    ],
  };
}
