// Public API: parseWorkbook, buildDmn, convert. Spec §5–§6.
import { writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, basename, extname, relative, isAbsolute, resolve, sep } from 'node:path';
import { loadConfig, deepMerge } from './config.js';
import { parseWorkbookSheets } from './excel-to-json.js';
import { buildDmn } from './json-to-dmn.js';
import { linkModels, mergeGroup, requirementWarnings, toWorkbookNames } from './drd.js';
import { ConversionError } from './errors.js';
import { analyzeModel } from './analyze.js';
import { readFileSync as _read } from 'node:fs';
import { dmnToModels } from './dmn-to-json.js';
import { modelsToWorkbook } from './json-to-excel.js';
import { readError } from './errors.js';

export { parseWorkbook } from './excel-to-json.js';
export { buildDmn, reparse } from './json-to-dmn.js';
export { loadConfig, DEFAULT_CONFIG, deepMerge } from './config.js';
export { analyzeModel } from './analyze.js';
export { dmnToModels } from './dmn-to-json.js';
export { modelsToWorkbook } from './json-to-excel.js';
export { ConversionError } from './errors.js';

function outputPath(model, inputPath, cfg) {
  const dir = cfg.output.outDir || dirname(inputPath);
  const id = model.__fileId || model.decisions[0].id;
  const file = cfg.output.fileNameTemplate
    .replace('<decisionId>', () => id)
    .replace('<sheetName>', () => model.__sheet || id);
  const path = join(dir, file);
  const rel = relative(dir, path);
  // '' = the directory itself (e.g. a "." template); '..' segments or an absolute path escape it.
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(
      `output path ${path} for decision '${id}' (sheet "${model.__sheet}") would be written outside the output directory ${dir} — check output.fileNameTemplate and the decision id`,
    );
  return path;
}

/** Whether two paths name the same file (also through links or a case-insensitive file system). */
function sameFile(a, b) {
  if (resolve(a) === resolve(b)) return true;
  try {
    const s = statSync(a);
    const t = statSync(b);
    return s.dev === t.dev && s.ino === t.ino;
  } catch {
    return false;
  }
}

/** The .model.json path written next to a DMN path, or null when JSON output is off. */
function jsonPathFor(dmnPath, cfg, options) {
  if (!(cfg.output.writeModelJson || options.json)) return null;
  return /\.dmn$/i.test(dmnPath)
    ? dmnPath.replace(/\.dmn$/i, '.model.json')
    : `${dmnPath}.model.json`;
}

/**
 * Convert a workbook to one DMN file per DMN sheet. Sheets are independent: an invalid
 * sheet is reported in `problems` without blocking its valid siblings (spec §7).
 * `options.out` names the .dmn file for a single selected sheet (an error for 2+ sheets).
 * @returns {Promise<{results:Array, problems:Array}>}
 */
export async function convert(inputPath, options = {}) {
  const cfg =
    options.config || loadConfig({ configPath: options.configPath, overrides: options.overrides });
  const parsed = await parseWorkbookSheets(inputPath, cfg, { sheet: options.sheet });
  const problems = parsed.filter((p) => p.error).map(({ sheet, error }) => ({ sheet, error }));

  // Failed sheets have no reliable list of exported names. With inference enabled
  // a consumer could otherwise be written as an independent decision.
  if (cfg.drd?.autoLink && problems.length && parsed.length > 1) {
    for (const { sheet, model } of parsed) {
      if (model)
        problems.push({
          sheet,
          error: new Error(
            'cannot infer decision links until all selected sheets parse successfully',
          ),
        });
    }
    return { results: [], problems };
  }

  // §3.7: sheets whose decisions refer to each other's results form one DRD file ("unit").
  const { groups } = linkModels(
    parsed.filter((p) => p.model).map((p) => p.model),
    cfg,
  );
  // Checked before anything is written, so a rejected --out leaves no files behind.
  if (options.out && groups.length + problems.length > 1)
    throw new Error(
      groups.length < parsed.length
        ? `--out is only valid for a single DMN sheet or one set of linked sheets (found ${parsed.length} sheets that give ${groups.length + problems.length} files); use --out-dir`
        : `--out is only valid for a single DMN sheet (found ${parsed.length}); use --out-dir`,
    );
  const units = [];
  for (const g of groups) {
    if (!g.problems.length) {
      units.push({
        members: g.models,
        model: g.models.length > 1 ? mergeGroup(g, cfg.platform) : g.models[0],
      });
      continue;
    }
    // A DRD is written as one file, so a link problem fails every sheet of it.
    const failing = new Set(g.problems.map((p) => p.model));
    for (const m of g.models) {
      const own = g.problems.filter((p) => p.model === m);
      const others = [...failing].filter((f) => f !== m).map((f) => `"${f.__sheet}"`);
      problems.push({
        sheet: m.__sheet,
        error: own.length
          ? new ConversionError(
              own.map(({ message, location }) => ({ message, location })),
              `Cannot convert sheet "${m.__sheet}":`,
            )
          : new Error(
              `not converted: its decision is linked (one DRD file) with sheet(s) ${others.join(', ')}, which failed`,
            ),
      });
    }
  }

  // An output (or its .model.json) that is the input workbook would destroy it.
  const assertNotInput = (dmnPath) => {
    for (const p of [dmnPath, jsonPathFor(dmnPath, cfg, options)])
      if (p && sameFile(p, inputPath))
        throw new Error(
          `output path ${p} is the input workbook — choose another --out / output.fileNameTemplate`,
        );
  };

  // --out names one file for the single sheet; checked before anything else (also for --validate-only).
  if (options.out && options.write !== false) assertNotInput(options.out);

  const results = [];
  const unitProblem = (unit, error) => {
    for (const m of unit.members) problems.push({ sheet: m.__sheet, error });
  };

  // Two units resolving to one output file would overwrite each other: fail them all.
  const paths = new Map();
  const colliding = new Set();
  if (!options.out && options.write !== false) {
    const byPath = new Map();
    for (const unit of units) {
      try {
        const path = outputPath(unit.model, inputPath, cfg);
        assertNotInput(path);
        paths.set(unit, path);
        const key = resolve(path).toLowerCase();
        byPath.set(key, [...(byPath.get(key) || []), unit]);
      } catch (error) {
        unitProblem(unit, error);
        colliding.add(unit);
      }
    }
    for (const group of byPath.values()) {
      if (group.length < 2) continue;
      const names = group
        .flatMap((u) => u.members)
        .map((m) => `"${m.__sheet}"`)
        .join(', ');
      for (const u of group) {
        unitProblem(
          u,
          new Error(
            `output path ${paths.get(u)} is used by sheets ${names} — check output.fileNameTemplate`,
          ),
        );
        colliding.add(u);
      }
    }
  }
  for (const unit of units.filter((u) => !colliding.has(u))) {
    try {
      const unitResults = unit.members.map((model) => ({
        sheet: model.__sheet,
        model,
        analysis:
          (cfg.analysis.enabled || options.analyze) && !model.decisions[0].literalExpression
            ? analyzeModel(model, cfg)
            : null,
        decisionId: model.decisions[0].id,
        warnings: model.__warnings || [],
      }));
      if (!options.validateOnly) {
        const xml = await buildDmn(unit.model, cfg);
        let written = {};
        if (options.write !== false) {
          const dmnPath = options.out || paths.get(unit) || outputPath(unit.model, inputPath, cfg);
          const jsonPath = jsonPathFor(dmnPath, cfg, options);
          mkdirSync(dirname(dmnPath), { recursive: true });
          writeFileSync(dmnPath, xml, 'utf8');
          written = { path: dmnPath };
          if (jsonPath) {
            // An --out name without a .dmn extension must not be overwritten by its model.
            writeFileSync(jsonPath, JSON.stringify(stripInternal(unit.model), null, 2), 'utf8');
            written.jsonPath = jsonPath;
          }
        }
        for (const r of unitResults) Object.assign(r, { xml }, written);
      }
      results.push(...unitResults);
    } catch (err) {
      unitProblem(unit, err);
    }
  }
  return { results, problems };
}

// DMN MODEL namespaces by version; only 1.3 (20191111) is supported (spec §6).
const DMN_VERSIONS = {
  'http://www.omg.org/spec/DMN/20151101/dmn.xsd': '1.1',
  'http://www.omg.org/spec/DMN/20180521/MODEL/': '1.2',
  'https://www.omg.org/spec/DMN/20211108/MODEL/': '1.4',
  'https://www.omg.org/spec/DMN/20230324/MODEL/': '1.5',
};

/** Reject a DMN whose root <definitions> uses another DMN version's namespace. */
function assertDmn13(xml) {
  const root = /<(?:([\w.-]+):)?definitions\b[^>]*>/.exec(xml.replace(/<!--[\s\S]*?-->/g, ''));
  if (!root) return; // not DMN at all: dmnToModels reports that
  const attr = root[1] ? `xmlns:${root[1]}` : 'xmlns';
  const ns = new RegExp(`\\s${attr}\\s*=\\s*(["'])(.*?)\\1`).exec(root[0])?.[2];
  const version = DMN_VERSIONS[ns];
  if (version)
    throw new Error(
      `this is a DMN ${version} file (namespace ${ns}), not DMN 1.3 — open and save it in a current Camunda Modeler to upgrade it`,
    );
}

function stripInternal(model) {
  const { __sheet, __warnings, __platform, __camunda8, __fileId, ...rest } = model;
  void __fileId;
  void __sheet;
  void __warnings;
  void __platform;
  void __camunda8;
  return rest;
}

/**
 * Reverse: read a .dmn file and write the equivalent .xlsx template.
 * `layoutUpgraded` is true when the template adds the allowed-values and/or input-variable
 * header rows (the returned `config` holds the layout to convert it back with)
 * although the config has none (it must be converted back with that layout).
 * @returns {Promise<{path:string, models:Array, config:object, platform:string, layoutUpgraded:boolean, warnings:string[]}>}
 */
export async function importDmn(dmnPath, options = {}) {
  const cfg =
    options.config || loadConfig({ configPath: options.configPath, overrides: options.overrides });
  let xml = options.xml;
  if (xml == null) {
    try {
      xml = _read(dmnPath, 'utf8');
    } catch (err) {
      throw readError(dmnPath, err) || err;
    }
  }
  let models;
  try {
    assertDmn13(xml);
    models = await dmnToModels(xml, cfg);
  } catch (err) {
    // Name the source file: moddle's parse errors ("unparsable content …") do not.
    throw dmnPath ? new Error(`Cannot import ${dmnPath}: ${err.message}`) : err;
  }
  // Platform detected from the source DMN's modeler metadata (§6.6). Surfaced so callers
  // (and the CLI) can re-convert the produced template with the matching --platform.
  const platform = models.some((m) => m.__platform === 'camunda8') ? 'camunda8' : 'camunda7';
  // References between decisions are written the workbook's way (Camunda 8 names, §3.7).
  toWorkbookNames(models, cfg, platform);
  // If the DMN carries allowed values but the config has no allowed-values row,
  // auto-upgrade to the opt-in layout (allowed values above the label row) so the
  // exported template is lossless.
  const hasAllowed = models.some((mo) =>
    [...(mo.decisions[0].inputs ?? []), ...(mo.decisions[0].outputs ?? [])].some(
      (c) => c.allowedValues,
    ),
  );
  let writeCfg = cfg;
  if (hasAllowed && cfg.header.allowedValuesOffset == null) {
    // Insert the new row above labels, shifting any later custom header rows as a unit.
    const insert = cfg.header.labelOffset;
    const header = { allowedValuesOffset: insert };
    for (const key of ['nameOffset', 'typeOffset', 'labelOffset', 'inputVariableOffset']) {
      if (cfg.header[key] >= insert) header[key] = cfg.header[key] + 1;
    }
    writeCfg = deepMerge(cfg, {
      header,
      rules: { startOffset: cfg.rules.startOffset + 1 },
    });
  }
  // Likewise for camunda:inputVariable: add its own row below the last header row.
  const hasInputVariable = models.some((mo) =>
    (mo.decisions[0].inputs ?? []).some((i) => i.inputVariable),
  );
  if (hasInputVariable && cfg.header.inputVariableOffset == null) {
    const H = writeCfg.header;
    const row = Math.max(H.nameOffset, H.typeOffset, H.labelOffset, H.allowedValuesOffset ?? 0) + 1;
    writeCfg = deepMerge(writeCfg, {
      header: { inputVariableOffset: row },
      rules: { startOffset: Math.max(writeCfg.rules.startOffset, row + 1) },
    });
  }
  const layoutUpgraded = writeCfg !== cfg;
  // A source without a .dmn extension gets ".xlsx" appended, so it is never overwritten.
  const out =
    options.out ||
    (dmnPath
      ? /\.dmn$/i.test(dmnPath)
        ? dmnPath.replace(/\.dmn$/i, '.xlsx')
        : `${dmnPath}.xlsx`
      : 'decision_DMN.xlsx');
  if (options.write !== false) {
    if (dmnPath && sameFile(out, dmnPath))
      throw new Error(
        `Cannot import ${dmnPath}: the output would overwrite the input DMN — choose another -o`,
      );
    try {
      // Like convert, create missing parent directories of the output (spec §7).
      mkdirSync(dirname(out), { recursive: true });
      await modelsToWorkbook(models, writeCfg, out);
    } catch (err) {
      throw err.code ? new Error(`Cannot write ${out}: ${err.message}`) : err;
    }
  }
  const warnings = [
    ...(models.__dropped || []).map(
      (what) =>
        `${what} is not imported — the workbook holds decision tables and literal expressions only`,
    ),
    ...requirementWarnings(models, { ...writeCfg, platform }),
  ];
  return { path: out, models, config: writeCfg, platform, layoutUpgraded, warnings };
}

export { basename, extname }; // re-export path helpers used by the CLI
