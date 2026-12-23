// Stage A: parse a workbook into intermediate models (one per DMN sheet). Spec §5.
import ExcelJS from 'exceljs';
import { accessSync, constants, statSync } from 'node:fs';
import { toNcNameId, cellRef, dedupe } from './ids.js';
import { ProblemCollector, readError } from './errors.js';
import {
  createEntryValidator,
  validateEntry,
  stringOutputShape,
  feelSyntaxError,
  isFeelName,
  feelNames,
} from './feel-validate.js';
import { parseDomain, outOfDomain } from './domain.js';
import { isAnyType, C8_UNSUPPORTED_HIT_POLICIES } from './config.js';

const AGGREGATORS = ['SUM', 'MIN', 'MAX', 'COUNT'];

function cellText(ws, row, col) {
  const cell = ws.getCell(row, col);
  const v = cell.text;
  return v == null ? '' : String(v).trim();
}

/** Whether the converter selects a sheet of this name (`cfg.sheet` match rules). */
export function sheetMatches(name, cfg) {
  const { match, value, caseInsensitive } = cfg.sheet;
  const a = caseInsensitive ? name.toLowerCase() : name;
  const b = caseInsensitive ? value.toLowerCase() : value;
  if (match === 'exact') return a === b;
  if (match === 'regex') return new RegExp(value, caseInsensitive ? 'i' : '').test(name);
  return a.includes(b);
}

export function selectSheets(workbook, cfg, only) {
  let sheets = workbook.worksheets.filter((ws) => sheetMatches(ws.name, cfg));
  if (only && only.length) sheets = sheets.filter((ws) => only.includes(ws.name));
  return sheets;
}

function markerNormalizer(cfg) {
  const ci = cfg.markers.caseInsensitive !== false;
  return (s) =>
    ci
      ? String(s ?? '')
          .trim()
          .toLowerCase()
      : String(s ?? '').trim();
}

function findMarkerRow(ws, cfg) {
  const nm = markerNormalizer(cfg);
  const inputKw = nm(cfg.markers.input);
  const outputKw = nm(cfg.markers.output);
  const expressionKw = nm(cfg.markers.expression ?? 'expression');
  for (let r = 1; r <= cfg.header.scanRows; r++) {
    for (let c = 1; c <= ws.columnCount; c++) {
      const t = nm(cellText(ws, r, c));
      if (t === inputKw || t === outputKw || t === expressionKw) return r;
    }
  }
  return 0;
}

export function parseSheet(ws, cfg) {
  const problems = new ProblemCollector({ failFast: cfg.validation.feel.failFast });
  const warnings = [];
  const check = createEntryValidator(cfg);
  const m = cfg.markers;
  const nm = markerNormalizer(cfg);
  const kw = {
    id: nm(m.id),
    name: nm(m.name),
    input: nm(m.input),
    output: nm(m.output),
    policy: nm(m.policy),
    annotations: nm(m.annotations),
    description: nm(m.description ?? 'description'),
    expression: nm(m.expression ?? 'expression'),
  };

  const M = findMarkerRow(ws, cfg);
  if (!M)
    throw new Error(
      `No input/output marker row found in "${ws.name}" (scanned first ${cfg.header.scanRows} rows)`,
    );

  const inputs = [];
  const outputs = [];
  const annotationCols = [];
  let idCol = null;
  let nameCol = null;
  let policyCol = null;
  let descriptionCol = null;
  const expressionCols = [];

  const avOffset = cfg.header.allowedValuesOffset;
  const ivOffset = cfg.header.inputVariableOffset ?? null;
  for (let c = 1; c <= ws.columnCount; c++) {
    const marker = nm(cellText(ws, M, c));
    if (!marker) continue;
    const desc = {
      col: c,
      name: cellText(ws, M + cfg.header.nameOffset, c),
      typeRef: cellText(ws, M + cfg.header.typeOffset, c),
      label: cellText(ws, M + cfg.header.labelOffset, c),
      allowedValues: avOffset == null ? null : cellText(ws, M + avOffset, c) || null,
      inputVariable: ivOffset == null ? null : cellText(ws, M + ivOffset, c) || null,
    };
    switch (marker) {
      case kw.id:
        if (idCol) problems.add('more than one ID column', cellRef(ws.name, M, c));
        idCol = desc;
        break;
      case kw.name:
        if (nameCol) problems.add('more than one name column', cellRef(ws.name, M, c));
        nameCol = desc;
        break;
      case kw.description:
        if (descriptionCol)
          problems.add('more than one description column', cellRef(ws.name, M, c));
        descriptionCol = desc;
        break;
      case kw.policy:
        if (policyCol) problems.add('more than one policy column', cellRef(ws.name, M, c));
        policyCol = desc;
        break;
      case kw.input:
        inputs.push(desc);
        break;
      case kw.output:
        outputs.push(desc);
        break;
      case kw.expression:
        expressionCols.push(desc);
        break;
      case kw.annotations:
        annotationCols.push(desc);
        break;
      default:
        break;
    }
  }

  if (!idCol) problems.add(`missing required ${m.id} marker column`);
  else if (!idCol.name)
    problems.add(
      `${m.id} column has no value`,
      cellRef(ws.name, M + cfg.header.nameOffset, idCol.col),
    );
  const decisionIdOf = () =>
    cfg.identity.sanitizeId
      ? toNcNameId(idCol.name, { upper: cfg.identity.idCase === 'upper' })
      : idCol.name;
  if (expressionCols.length)
    return parseLiteralSheet(ws, cfg, {
      M,
      m,
      problems,
      warnings,
      expressionCols,
      tableCols: [...inputs, ...outputs, ...annotationCols, ...(policyCol ? [policyCol] : [])],
      idCol,
      nameCol,
      descriptionCol,
      decisionIdOf,
    });

  if (outputs.length === 0) problems.add('no output column found (DMN requires ≥1 output)');
  // DMN allows a table without inputs (every rule always matches) — legal but rarely intended.
  if (inputs.length === 0)
    warnings.push({ message: 'no input columns found — every rule matches unconditionally' });

  // Clause ids are derived from the technical names (§6.4), so they must be unique per sheet.
  const nameCells = new Map();
  for (const d of [...inputs, ...outputs].sort((a, b) => a.col - b.col)) {
    if (!d.name) continue;
    const ref = cellRef(ws.name, M + cfg.header.nameOffset, d.col);
    if (nameCells.has(d.name))
      problems.add(
        `duplicate technical name '${d.name}' (already used at ${nameCells.get(d.name)})`,
        ref,
      );
    else nameCells.set(d.name, ref);
  }

  for (const d of [...inputs, ...outputs]) {
    const role = inputs.includes(d) ? 'input' : 'output';
    if (!d.name)
      problems.add(
        `missing technical name for ${role}`,
        cellRef(ws.name, M + cfg.header.nameOffset, d.col),
      );
    if (!d.typeRef)
      problems.add(
        `missing typeRef for ${role} '${d.name}'`,
        cellRef(ws.name, M + cfg.header.typeOffset, d.col),
      );
    else if (!cfg.types.allowed.includes(d.typeRef) && !isAnyType(d.typeRef, cfg))
      problems.add(
        `unknown typeRef '${d.typeRef}'`,
        cellRef(ws.name, M + cfg.header.typeOffset, d.col),
      );
    else if (
      // Camunda 8's FEEL engine supports the full DMN type set, so the narrow
      // decision-table type restriction only applies to Camunda 7.
      cfg.platform !== 'camunda8' &&
      cfg.types.nonCamundaTypeAction !== 'off' &&
      !isAnyType(d.typeRef, cfg) &&
      !cfg.types.camundaTypes.includes(d.typeRef)
    ) {
      const hint = cfg.types.numeric.includes(d.typeRef)
        ? " — Camunda's decision-table types are integer/long/double"
        : ' — not a Camunda decision-table type';
      const msg = `typeRef '${d.typeRef}' is valid DMN/FEEL but not a Camunda type${hint}`;
      const loc = cellRef(ws.name, M + cfg.header.typeOffset, d.col);
      if (cfg.types.nonCamundaTypeAction === 'error') problems.add(msg, loc);
      else warnings.push({ message: msg, location: loc });
    }
  }

  // The technical name of an input is its DMN input expression (§3.2) — any FEEL
  // expression (`amount`, `customer.age`, `amount * 1.2`, `date(orderDate)`), so it is
  // syntax-checked here; the result type is only known at run time.
  // camunda:inputVariable (§3.2) names the input value inside the entries, so it must be a
  // FEEL name. Camunda 8 has no such attribute (entries use `?`): it is dropped with a warning.
  for (const d of inputs) {
    if (!d.inputVariable) continue;
    const loc = cellRef(ws.name, M + ivOffset, d.col);
    if (!isFeelName(d.inputVariable))
      problems.add(`input variable '${d.inputVariable}' of '${d.name}' is not a FEEL name`, loc);
    else if (cfg.platform === 'camunda8')
      warnings.push({
        message: `camunda:inputVariable '${d.inputVariable}' of input '${d.name}' is Camunda 7 only — not emitted for Camunda 8 (use ? in the entries)`,
        location: loc,
      });
  }

  if (cfg.validation.feel.mode !== 'off')
    for (const d of inputs) {
      const err = d.name && feelSyntaxError(d.name, 'expression');
      if (err)
        problems.add(
          `input expression '${d.name}': ${err}`,
          cellRef(ws.name, M + cfg.header.nameOffset, d.col),
        );
    }

  const hitPolicy = (
    policyCol && policyCol.name ? policyCol.name : cfg.hitPolicy.default
  ).toUpperCase();
  let aggregation = null;
  if (hitPolicy === 'COLLECT' && policyCol) {
    const aggRow = M + cfg.hitPolicy.aggregatorOffset;
    aggregation = cellText(ws, aggRow, policyCol.col).toUpperCase() || null;
    if (aggregation && !AGGREGATORS.includes(aggregation))
      problems.add(
        `unknown COLLECT aggregator '${aggregation}' (expected ${AGGREGATORS.join(', ')})`,
        cellRef(ws.name, aggRow, policyCol.col),
      );
  }
  if (!cfg.hitPolicy.allowed.map((h) => h.toUpperCase()).includes(hitPolicy))
    problems.add(
      `unknown hit policy '${hitPolicy}' (expected one of ${cfg.hitPolicy.allowed.join(', ')})`,
    );
  // Camunda 8 does not implement the PRIORITY / OUTPUT ORDER hit policies.
  else if (cfg.platform === 'camunda8' && C8_UNSUPPORTED_HIT_POLICIES.includes(hitPolicy))
    problems.add(
      `hit policy '${hitPolicy}' is not supported by Camunda 8 (use COLLECT or RULE ORDER)`,
    );

  if (['PRIORITY', 'OUTPUT ORDER'].includes(hitPolicy)) {
    for (const o of outputs)
      if (!o.allowedValues)
        problems.add(
          `hit policy '${hitPolicy}' requires output allowed values for '${o.name}'`,
          cellRef(ws.name, M + avOffset, o.col),
        );
  }

  for (const d of [...inputs, ...outputs]) {
    if (d.allowedValues) {
      const err = check(d.allowedValues, d.typeRef, 'unary');
      if (err) problems.add(`allowed values: ${err}`, cellRef(ws.name, M + avOffset, d.col));
      else if (cfg.validation.enforceAllowedValues) d.domain = parseDomain(d.allowedValues);
    }
  }
  /** §3.6: report entry items outside the column's declared domain (when enforced). */
  const checkDomain = (d, role, text, unit, r) => {
    if (!d.domain) return;
    const bad = outOfDomain(text, d.domain, unit);
    if (bad.length)
      problems.add(
        `${role} '${d.name}': ${bad.join(', ')} is outside the allowed values ${d.allowedValues}`,
        cellRef(ws.name, r, d.col),
      );
  };

  const io = [...inputs, ...outputs];
  const startRow = M + cfg.rules.startOffset;
  const rules = [];
  const ruleIds = new Set();
  let seq = 0;
  const anyTokens = new Set(cfg.rules.anyInputTokens || []);
  const normInput = (t) => (anyTokens.has(t) ? cfg.rules.emitAnyInputAs : t);
  for (let r = startRow; r <= ws.rowCount + 1; r++) {
    const values = io.map((d) => cellText(ws, r, d.col));
    if (cfg.rules.stopOnEmptyRow && values.every((v) => v === '')) break;

    const inputEntries = inputs.map((d) => normInput(cellText(ws, r, d.col)));
    const outputEntries = outputs.map((d) => cellText(ws, r, d.col));

    const feelMode = cfg.validation.feel.mode;
    inputs.forEach((d, i) => {
      // Domain checks run for every input; FEEL validation only where the mode applies.
      const feelApplies =
        feelMode === 'all-inputs' || (feelMode === 'any-inputs' && isAnyType(d.typeRef, cfg));
      const err = feelApplies ? check(inputEntries[i], d.typeRef, 'unary') : null;
      if (err) problems.add(`input '${d.name}': ${err}`, cellRef(ws.name, r, d.col));
      // Camunda 8 drops camunda:inputVariable, so an entry using it would silently never match.
      else if (
        cfg.platform === 'camunda8' &&
        d.inputVariable &&
        feelNames(inputEntries[i], 'unary').has(d.inputVariable)
      )
        problems.add(
          `input '${d.name}': uses camunda:inputVariable '${d.inputVariable}', which Camunda 8 does not support — write ? instead`,
          cellRef(ws.name, r, d.col),
        );
      else checkDomain(d, 'input', inputEntries[i], 'unary', r);
    });
    outputs.forEach((d, i) => {
      let text = outputEntries[i];
      if (text === '') return;
      const loc = cellRef(ws.name, r, d.col);
      // §3b: a string output must be a quoted literal (or, with types.string.allowExpressions,
      // a FEEL expression) unless requireQuotes is off; with autoQuote a raw value — a bare
      // word, a number, or non-FEEL text — is wrapped before it is validated and emitted.
      const shape = d.typeRef === 'string' ? stringOutputShape(text) : null;
      const unquoted =
        shape === 'raw' || (shape === 'expression' && cfg.types.string?.allowExpressions === false);
      if (unquoted && !cfg.outputEntries.requireQuotes) {
        const err = feelSyntaxError(text, 'expression');
        if (err) problems.add(`output '${d.name}': ${err}`, loc);
        return;
      }
      const wrap = shape === 'raw' && cfg.outputEntries.autoQuote;
      if (wrap) text = outputEntries[i] = `"${text.replace(/^"|"$/g, '')}"`;
      const err = check(text, d.typeRef, 'expression');
      if (err) problems.add(`output '${d.name}': ${err}`, loc);
      else if (unquoted && !wrap) problems.add(`output '${d.name}' must be a quoted string`, loc);
      else checkDomain(d, 'output', text, 'expression', r);
    });

    const description = annotationCols
      .map((d) => cellText(ws, r, d.col))
      .filter(Boolean)
      .join(m.annotationSeparator);

    seq += 1;
    const rule = {
      // A template without <n>/<row> would repeat; collisionSuffix keeps rule ids unique.
      id: dedupe(
        cfg.rules.idTemplate.replace('<n>', String(seq)).replace('<row>', String(r)),
        ruleIds,
        cfg.identity.collisionSuffix,
      ),
      seq,
      row: r,
      inputEntries,
      outputEntries,
    };
    if (description) rule.description = description;
    rules.push(rule);
  }
  if (rules.length === 0)
    problems.add(`no rules found in "${ws.name}" (no data rows below the header)`);

  problems.throwIfAny(`Cannot convert sheet "${ws.name}":`);

  const decisionId = decisionIdOf();
  const decisionName = nameCol && nameCol.name ? nameCol.name : idCol.name;
  const decisionDescription = descriptionCol && descriptionCol.name ? descriptionCol.name : null;

  return withLocations(
    {
      definitions: {
        id: `definitions_${decisionId}`,
        name: decisionName,
        namespace: cfg.output.namespace,
      },
      decisions: [
        {
          id: decisionId,
          name: decisionName,
          ...(decisionDescription ? { description: decisionDescription } : {}),
          hitPolicy,
          aggregation,
          inputs: inputs.map((d) => ({
            label: d.label || undefined,
            expression: d.name,
            ...(d.inputVariable ? { inputVariable: d.inputVariable } : {}),
            typeRef: d.typeRef,
            allowedValues: d.allowedValues,
          })),
          outputs: outputs.map((d) => ({
            name: d.name,
            label: d.label || undefined,
            typeRef: d.typeRef,
            allowedValues: d.allowedValues,
          })),
          rules,
        },
      ],
      __warnings: warnings,
    },
    { inputs: inputs.map((d) => cellRef(ws.name, M + cfg.header.nameOffset, d.col)) },
  );
}

/**
 * Attach where each referring expression sits (for DRD link errors, §3.7) as a non-enumerable
 * property, so it never shows up in the model JSON or in model comparisons.
 */
function withLocations(model, locations) {
  Object.defineProperty(model, '__locations', { value: locations, enumerable: false });
  return model;
}

/**
 * A literal-expression decision sheet (§3.7): `ID` / `name` / `description` columns plus one
 * `expression` column — variable name on the name row, typeRef on the type row, and the FEEL
 * expression on the first rule row. It cannot be mixed with decision-table columns.
 */
function parseLiteralSheet(ws, cfg, ctx) {
  const { M, m, problems, warnings, expressionCols, tableCols, idCol, nameCol } = ctx;
  const col = expressionCols[0];
  for (const extra of expressionCols.slice(1))
    problems.add(
      `more than one ${m.expression ?? 'expression'} column`,
      cellRef(ws.name, M, extra.col),
    );
  for (const t of tableCols)
    problems.add(
      `a sheet holds either a decision table (${m.input}/${m.output}) or one ${m.expression ?? 'expression'} — not both`,
      cellRef(ws.name, M, t.col),
    );
  const nameLoc = cellRef(ws.name, M + cfg.header.nameOffset, col.col);
  const typeLoc = cellRef(ws.name, M + cfg.header.typeOffset, col.col);
  const textRow = M + cfg.rules.startOffset;
  const textLoc = cellRef(ws.name, textRow, col.col);
  const text = cellText(ws, textRow, col.col);
  if (!col.name) problems.add('missing variable name for the expression', nameLoc);
  else if (!isFeelName(col.name))
    problems.add(`variable name '${col.name}' is not a FEEL name`, nameLoc);
  if (!col.typeRef) problems.add(`missing typeRef for expression '${col.name}'`, typeLoc);
  else if (!cfg.types.allowed.includes(col.typeRef) && !isAnyType(col.typeRef, cfg))
    problems.add(`unknown typeRef '${col.typeRef}'`, typeLoc);
  else if (
    cfg.platform !== 'camunda8' &&
    cfg.types.nonCamundaTypeAction !== 'off' &&
    !isAnyType(col.typeRef, cfg) &&
    !cfg.types.camundaTypes.includes(col.typeRef)
  ) {
    const msg = `typeRef '${col.typeRef}' is valid DMN/FEEL but not a Camunda type`;
    if (cfg.types.nonCamundaTypeAction === 'error') problems.add(msg, typeLoc);
    else warnings.push({ message: msg, location: typeLoc });
  }
  if (!text) problems.add(`expression '${col.name}' has no FEEL text (row ${textRow})`, textLoc);
  else if (col.typeRef) {
    const err = validateEntry(text, col.typeRef, 'expression', cfg, { literalDecision: true });
    if (err) problems.add(`expression '${col.name}': ${err}`, textLoc);
  }
  problems.throwIfAny(`Cannot convert sheet "${ws.name}":`);

  const decisionId = ctx.decisionIdOf();
  const decisionName = nameCol && nameCol.name ? nameCol.name : idCol.name;
  const description = ctx.descriptionCol?.name || null;
  return withLocations(
    {
      definitions: {
        id: `definitions_${decisionId}`,
        name: decisionName,
        namespace: cfg.output.namespace,
      },
      decisions: [
        {
          id: decisionId,
          name: decisionName,
          ...(description ? { description } : {}),
          literalExpression: { variable: col.name, typeRef: col.typeRef, text },
        },
      ],
      __warnings: warnings,
    },
    { literal: textLoc },
  );
}

/**
 * Parse every selected sheet independently (spec §7: atomic per sheet).
 * @returns {Promise<Array<{sheet:string, model?:object, error?:Error}>>} one entry per sheet
 */
export async function parseWorkbookSheets(path, cfg, { sheet } = {}) {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs reports a directory as a corrupt zip and a missing file without the
    // error code, so check readability first and name the path (spec §7).
    if (statSync(path).isDirectory()) throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });
    accessSync(path, constants.R_OK);
    await workbook.xlsx.readFile(path);
  } catch (err) {
    throw (
      readError(path, err) || new Error(`${path} is not a valid .xlsx workbook (${err.message})`)
    );
  }
  const sheets = selectSheets(workbook, cfg, sheet);
  if (sheets.length === 0) {
    const wanted = sheet && sheet.length ? sheet.map((n) => `"${n}"`).join(', ') : null;
    throw new Error(
      wanted
        ? `No sheet named ${wanted} matching "${cfg.sheet.value}" found in ${path} (--sheet only narrows the sheets selected by sheet.match/sheet.value; rename the sheet or change the sheet config)`
        : `No sheet matching "${cfg.sheet.value}" found in ${path}`,
    );
  }
  const parsed = sheets.map((ws) => {
    try {
      const model = parseSheet(ws, cfg);
      model.__sheet = ws.name;
      return { sheet: ws.name, model };
    } catch (error) {
      return { sheet: ws.name, error };
    }
  });
  return rejectDuplicateIds(parsed);
}

/**
 * Two sheets with the same decision id would write the same file, so every sheet in
 * the collision fails (spec §3). Ids are compared case-folded: `shipping.dmn` and
 * `SHIPPING.dmn` are one file on case-insensitive file systems.
 */
function rejectDuplicateIds(parsed) {
  const byId = new Map();
  for (const p of parsed.filter((p) => p.model)) {
    const key = p.model.decisions[0].id.toLowerCase();
    byId.set(key, [...(byId.get(key) || []), p]);
  }
  for (const group of byId.values()) {
    if (group.length < 2) continue;
    const names = group.map((p) => `"${p.sheet}"`).join(', ');
    const ids = [...new Set(group.map((p) => p.model.decisions[0].id))].join("' / '");
    for (const p of group) {
      p.error = new Error(
        `duplicate decision id '${ids}' in sheets ${names} — each sheet needs its own id (the files would overwrite each other)`,
      );
      delete p.model;
    }
  }
  return parsed;
}

/** Parse all selected sheets; throws the first sheet's error if any sheet is invalid. */
export async function parseWorkbook(path, cfg, options = {}) {
  const parsed = await parseWorkbookSheets(path, cfg, options);
  const failed = parsed.find((p) => p.error);
  if (failed) throw failed.error;
  return parsed.map((p) => p.model);
}

export { cellText };
