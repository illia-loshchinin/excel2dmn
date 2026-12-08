// Opt-in diagnostics bundle for bug reports (`convert --diagnostics <file>`).
// Written only when asked, only to the path given, never sent anywhere. It records the tool and
// runtime versions, which options were used, the non-default config, and what the conversion found.
// It deliberately leaves out file paths, rule rows and cell values, but error and warning messages
// can quote a cell, so the user should read it before attaching it to an issue.
import { DEFAULT_CONFIG } from './config.js';
import { diffConfig } from './init-config.js';

export const DIAGNOSTICS_VERSION = 1;

/** Config keys whose values are local paths, replaced so the bundle never leaks a directory name. */
const PATH_KEYS = [['output', 'outDir']];

function redactConfig(config) {
  const diff = diffConfig(DEFAULT_CONFIG, config);
  for (const [section, key] of PATH_KEYS) if (diff[section]?.[key]) diff[section][key] = '<path>';
  return diff;
}

/** Replace known local paths (longest first, so a file inside a directory is labelled as the file). */
function redactPaths(text, paths) {
  let out = String(text);
  for (const [path, label] of [...paths].sort((a, b) => b[0].length - a[0].length))
    if (path) out = out.split(path).join(label);
  return out;
}

const problemList = (error, paths) =>
  Array.isArray(error?.problems)
    ? error.problems.map(({ message, location }) => ({
        message: redactPaths(message, paths),
        ...(location && { location }),
      }))
    : [{ message: redactPaths(error?.message ?? String(error), paths) }];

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
      ...(error && { error: redactPaths(error.message, paths) }),
    },
    sheets: [
      ...results.map((r) => ({
        sheet: r.sheet,
        status: 'ok',
        decisionId: r.decisionId,
        shape: describeModel(r.model),
        warnings: (r.warnings ?? []).map(({ message, location }) => ({
          message,
          ...(location && { location }),
        })),
        ...(r.analysis?.findings?.length && {
          analysis: r.analysis.findings.map(({ check, severity, message }) => ({
            check,
            severity,
            message,
          })),
        }),
      })),
      ...problems.map((p) => ({
        sheet: p.sheet,
        status: 'failed',
        problems: problemList(p.error, paths),
      })),
    ],
  };
}
